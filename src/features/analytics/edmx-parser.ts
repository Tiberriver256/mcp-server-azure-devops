import { AzureDevOpsError } from '../../shared/errors/azure-devops-errors.ts';
import {
  findXmlTagEnd,
  isXmlNameChar,
  isXmlNameStart,
  isXmlWhitespace,
  scanXmlAttributes,
  stripXmlComments,
} from '../../shared/utils/xml-scanner.ts';
import type {
  EdmxEntitySet,
  EdmxEntityType,
  EdmxNavigationProperty,
  EdmxProperty,
  ParsedEdmxMetadata,
} from './types.ts';

const EDMX_HEADER_RE = /<(?:[A-Za-z_][\w.-]*:)?(?:Edmx|Schema)\b/i;
const COLLECTION_TYPE_RE = /^Collection\(.+\)$/i;

function stripNamespacePrefix(qualifiedName: string): string {
  const idx = qualifiedName.lastIndexOf('.');
  return idx === -1 ? qualifiedName : qualifiedName.slice(idx + 1);
}

/**
 * Resolve inherited keys, properties, and navigation properties along `BaseType`
 * chains (with cycle protection) so callers inspecting derived EntityTypes see
 * the complete effective schema.
 */
function resolveEntityTypeInheritance(
  rawTypes: Map<string, EdmxEntityType>,
): Map<string, EdmxEntityType> {
  let hasAnyBaseType = false;
  for (const et of rawTypes.values()) {
    if (et.baseType) {
      hasAnyBaseType = true;
      break;
    }
  }
  if (!hasAnyBaseType) {
    return rawTypes;
  }

  const resolved = new Map<string, EdmxEntityType>();

  const resolveOne = (
    name: string,
    visiting: Set<string>,
  ): EdmxEntityType | undefined => {
    const cached = resolved.get(name);
    if (cached) {
      return cached;
    }
    const raw = rawTypes.get(name);
    if (!raw) {
      return undefined;
    }
    if (!raw.baseType || visiting.has(name)) {
      resolved.set(name, raw);
      return raw;
    }

    visiting.add(name);
    const parentShortName = stripNamespacePrefix(raw.baseType);
    const parent = resolveOne(parentShortName, visiting);
    visiting.delete(name);

    if (!parent) {
      resolved.set(name, raw);
      return raw;
    }

    const keys = Array.from(new Set([...parent.keys, ...raw.keys]));
    const propMap = new Map<string, EdmxProperty>();
    for (const p of parent.properties) {
      propMap.set(p.name, p);
    }
    for (const p of raw.properties) {
      propMap.set(p.name, p);
    }
    const navMap = new Map<string, EdmxNavigationProperty>();
    for (const n of parent.navigationProperties) {
      navMap.set(n.name, n);
    }
    for (const n of raw.navigationProperties) {
      navMap.set(n.name, n);
    }

    const merged: EdmxEntityType = {
      name: raw.name,
      baseType: raw.baseType,
      keys,
      properties: Array.from(propMap.values()),
      navigationProperties: Array.from(navMap.values()),
    };
    resolved.set(name, merged);
    return merged;
  };

  for (const name of rawTypes.keys()) {
    resolveOne(name, new Set());
  }

  return resolved;
}

interface MutableEntityType {
  readonly name: string;
  readonly baseType?: string;
  readonly keys: string[];
  readonly properties: EdmxProperty[];
  readonly navigationProperties: EdmxNavigationProperty[];
}

/**
 * Zero-dependency single-pass OData v4 EDMX / CSDL XML parser for Azure DevOps
 * Analytics `$metadata` documents.
 */
export function parseEdmxMetadata(xmlInput: string): ParsedEdmxMetadata {
  if (typeof xmlInput !== 'string' || xmlInput.trim().length === 0) {
    throw new AzureDevOpsError(
      'Analytics $metadata response was empty; expected an OData EDMX XML document.',
    );
  }

  const cleaned = stripXmlComments(xmlInput);
  if (!EDMX_HEADER_RE.test(cleaned)) {
    throw new AzureDevOpsError(
      'Analytics $metadata response did not contain a valid OData EDMX/Schema XML document.',
    );
  }

  let namespace: string | undefined;
  const rawEntityTypes = new Map<string, EdmxEntityType>();
  const entitySets: EdmxEntitySet[] = [];
  const seenSets = new Set<string>();

  let currentEntityType: MutableEntityType | null = null;
  let currentEntityKeySet: Set<string> | null = null;
  let inKey = false;

  const len = cleaned.length;
  let pos = 0;

  while (pos < len) {
    const lt = cleaned.indexOf('<', pos);
    if (lt === -1 || lt + 1 >= len) {
      break;
    }

    const first = cleaned.charCodeAt(lt + 1);
    if (first === 63 || first === 33) {
      // Processing instruction (<?...?>) or declaration (<!...>)
      const end = findXmlTagEnd(cleaned, lt + 2);
      if (end === -1) {
        break;
      }
      pos = end + 1;
      continue;
    }

    const isClose = first === 47;
    const nameStart = isClose ? lt + 2 : lt + 1;
    if (nameStart >= len || !isXmlNameStart(cleaned.charCodeAt(nameStart))) {
      pos = lt + 1;
      continue;
    }

    let i = nameStart + 1;
    let colonPos = -1;
    while (i < len) {
      const code = cleaned.charCodeAt(i);
      if (code === 58 && colonPos === -1) {
        colonPos = i;
        i += 1;
      } else if (isXmlNameChar(code)) {
        i += 1;
      } else {
        break;
      }
    }
    const nameEnd = i;
    const localStart = colonPos !== -1 ? colonPos + 1 : nameStart;
    const localTag = cleaned.slice(localStart, nameEnd);

    if (isClose) {
      const closeEnd = cleaned.indexOf('>', nameEnd);
      if (closeEnd === -1) {
        break;
      }
      if (localTag === 'EntityType') {
        currentEntityType = null;
        currentEntityKeySet = null;
        inKey = false;
      } else if (localTag === 'Key') {
        inKey = false;
      }
      pos = closeEnd + 1;
      continue;
    }

    const tagEnd = findXmlTagEnd(cleaned, nameEnd);
    if (tagEnd === -1) {
      break;
    }

    let attrEnd = tagEnd;
    while (
      attrEnd > nameEnd &&
      isXmlWhitespace(cleaned.charCodeAt(attrEnd - 1))
    ) {
      attrEnd -= 1;
    }
    const isSelfClosing =
      attrEnd > nameEnd && cleaned.charCodeAt(attrEnd - 1) === 47;
    if (isSelfClosing) {
      attrEnd -= 1;
    }

    switch (localTag) {
      case 'Schema': {
        if (namespace === undefined) {
          scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
            if (attrName === 'Namespace') {
              const trimmed = attrVal.trim();
              if (trimmed.length > 0) {
                namespace = trimmed;
              }
            }
          });
        }
        break;
      }
      case 'EntityType': {
        let name = '';
        let baseType: string | undefined;
        scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
          if (attrName === 'Name') {
            name = attrVal.trim();
          } else if (attrName === 'BaseType') {
            const trimmed = attrVal.trim();
            if (trimmed.length > 0) {
              baseType = trimmed;
            }
          }
        });
        if (name) {
          const entity: MutableEntityType = {
            name,
            ...(baseType !== undefined ? { baseType } : {}),
            keys: [],
            properties: [],
            navigationProperties: [],
          };
          rawEntityTypes.set(name, entity);
          currentEntityType = isSelfClosing ? null : entity;
          currentEntityKeySet = isSelfClosing ? null : new Set<string>();
          inKey = false;
        } else {
          currentEntityType = null;
          currentEntityKeySet = null;
          inKey = false;
        }
        break;
      }
      case 'Key': {
        if (currentEntityType && !isSelfClosing) {
          inKey = true;
        }
        break;
      }
      case 'PropertyRef': {
        if (currentEntityType && currentEntityKeySet && inKey) {
          let refName = '';
          scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
            if (attrName === 'Name') {
              refName = attrVal.trim();
            }
          });
          if (refName && !currentEntityKeySet.has(refName)) {
            currentEntityKeySet.add(refName);
            currentEntityType.keys.push(refName);
          }
        }
        break;
      }
      case 'Property': {
        if (currentEntityType) {
          let propName = '';
          let propType = '';
          let nullable = true;
          scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
            if (attrName === 'Name') {
              propName = attrVal.trim();
            } else if (attrName === 'Type') {
              propType = attrVal.trim();
            } else if (attrName === 'Nullable') {
              nullable = attrVal.trim().toLowerCase() !== 'false';
            }
          });
          if (propName && propType) {
            currentEntityType.properties.push({
              name: propName,
              type: propType,
              nullable,
            });
          }
        }
        break;
      }
      case 'NavigationProperty': {
        if (currentEntityType) {
          let navName = '';
          let navType = '';
          scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
            if (attrName === 'Name') {
              navName = attrVal.trim();
            } else if (attrName === 'Type') {
              navType = attrVal.trim();
            }
          });
          if (navName && navType) {
            currentEntityType.navigationProperties.push({
              name: navName,
              type: navType,
              isCollection: COLLECTION_TYPE_RE.test(navType),
            });
          }
        }
        break;
      }
      case 'EntitySet': {
        let name = '';
        let entityType = '';
        scanXmlAttributes(cleaned, nameEnd, attrEnd, (attrName, attrVal) => {
          if (attrName === 'Name') {
            name = attrVal.trim();
          } else if (attrName === 'EntityType') {
            entityType = attrVal.trim();
          }
        });
        if (name && entityType && !seenSets.has(name)) {
          seenSets.add(name);
          entitySets.push({
            name,
            entityType,
            shortEntityType: stripNamespacePrefix(entityType),
          });
        }
        break;
      }
      default:
        break;
    }

    pos = tagEnd + 1;
  }

  const entityTypes = resolveEntityTypeInheritance(rawEntityTypes);

  return {
    ...(namespace !== undefined ? { namespace } : {}),
    entitySets,
    entityTypes,
  };
}
