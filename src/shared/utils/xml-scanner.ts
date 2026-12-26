/**
 * Zero-dependency pure-core XML lexical primitives shared by OData EDMX and
 * Azure DevOps work-item form layout parsers.
 */

const XML_ENTITY_RE = /&(#(?:x|X)[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g;
const XML_COMMENT_RE = /<!--[\s\S]*?-->/g;

export function isXmlNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

export function isXmlNameChar(code: number): boolean {
  return (
    isXmlNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 46
  );
}

export function isXmlAttrNameChar(code: number): boolean {
  return isXmlNameChar(code) || code === 58;
}

export function isXmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

/**
 * Decode standard XML named entities (`&lt;`, `&gt;`, `&quot;`, `&apos;`,
 * `&amp;`) and numeric decimal/hexadecimal character references (`&#...;`,
 * `&#x...;`, `&#X...;`). Out-of-range numeric references are preserved verbatim.
 */
export function decodeXmlEntities(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(XML_ENTITY_RE, (match, entity: string) => {
    switch (entity) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'amp':
        return '&';
      default: {
        const isHex = entity.startsWith('#x') || entity.startsWith('#X');
        const codePoint = Number.parseInt(
          isHex ? entity.slice(2) : entity.slice(1),
          isHex ? 16 : 10,
        );
        if (
          Number.isInteger(codePoint) &&
          codePoint >= 0 &&
          codePoint <= 0x10ffff
        ) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
    }
  });
}

/**
 * Iteratively remove XML comments (`<!-- ... -->`) so nested comment sequences
 * cannot leave behind stray comment fragments.
 */
export function stripXmlComments(xml: string): string {
  if (!xml.includes('<!--')) {
    return xml;
  }
  let result = xml;
  let previous: string;
  do {
    previous = result;
    result = result.replace(XML_COMMENT_RE, '');
  } while (result !== previous);
  return result;
}

/**
 * Scan from `startIndex` (right after an XML tag name) to the unquoted closing
 * `>` of that opening/self-closing tag so `>` characters inside quoted attribute
 * values never truncate the tag.
 */
export function findXmlTagEnd(xml: string, startIndex: number): number {
  let quote = 0;
  const len = xml.length;
  for (let i = startIndex; i < len; i += 1) {
    const code = xml.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) {
        quote = 0;
      }
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
}

/**
 * Scan XML tag attributes in `xml[start..end)` and invoke `onAttr(name, value)`
 * without allocating an intermediate attribute map per element.
 */
export function scanXmlAttributes(
  xml: string,
  start: number,
  end: number,
  onAttr: (name: string, value: string) => void,
): void {
  let i = start;
  while (i < end) {
    while (i < end && isXmlWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    if (i >= end) {
      break;
    }
    if (!isXmlNameStart(xml.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const nameStart = i;
    i += 1;
    while (i < end && isXmlAttrNameChar(xml.charCodeAt(i))) {
      i += 1;
    }
    const nameEnd = i;
    while (i < end && isXmlWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    if (i >= end || xml.charCodeAt(i) !== 61) {
      continue;
    }
    i += 1;
    while (i < end && isXmlWhitespace(xml.charCodeAt(i))) {
      i += 1;
    }
    if (i >= end) {
      break;
    }
    const quote = xml.charCodeAt(i);
    if (quote !== 34 && quote !== 39) {
      continue;
    }
    const valStart = i + 1;
    const valEnd = xml.indexOf(quote === 34 ? '"' : "'", valStart);
    if (valEnd === -1 || valEnd >= end) {
      break;
    }
    onAttr(
      xml.slice(nameStart, nameEnd),
      decodeXmlEntities(xml.slice(valStart, valEnd)),
    );
    i = valEnd + 1;
  }
}
