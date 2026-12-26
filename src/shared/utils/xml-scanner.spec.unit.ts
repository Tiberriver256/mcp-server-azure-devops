import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeXmlEntities,
  findXmlTagEnd,
  isXmlAttrNameChar,
  isXmlNameChar,
  isXmlNameStart,
  isXmlWhitespace,
  scanXmlAttributes,
  stripXmlComments,
} from './xml-scanner.ts';

void describe('xml-scanner pure-core primitives', () => {
  void describe('character predicates', () => {
    void it('classifies XML name start, name, attribute name, and whitespace characters', () => {
      assert.strictEqual(isXmlNameStart('A'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameStart('Z'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameStart('a'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameStart('z'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameStart('_'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameStart('0'.charCodeAt(0)), false);
      assert.strictEqual(isXmlNameStart('-'.charCodeAt(0)), false);
      assert.strictEqual(isXmlNameStart(':'.charCodeAt(0)), false);

      assert.strictEqual(isXmlNameChar('0'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameChar('9'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameChar('-'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameChar('.'.charCodeAt(0)), true);
      assert.strictEqual(isXmlNameChar(':'.charCodeAt(0)), false);

      assert.strictEqual(isXmlAttrNameChar(':'.charCodeAt(0)), true);
      assert.strictEqual(isXmlAttrNameChar('a'.charCodeAt(0)), true);
      assert.strictEqual(isXmlAttrNameChar('='.charCodeAt(0)), false);

      assert.strictEqual(isXmlWhitespace(32), true); // space
      assert.strictEqual(isXmlWhitespace(9), true); // tab
      assert.strictEqual(isXmlWhitespace(10), true); // LF
      assert.strictEqual(isXmlWhitespace(13), true); // CR
      assert.strictEqual(isXmlWhitespace('a'.charCodeAt(0)), false);
    });
  });

  void describe('decodeXmlEntities', () => {
    void it('returns strings without ampersands unchanged on the fast path', () => {
      assert.strictEqual(decodeXmlEntities('PlainText_123'), 'PlainText_123');
      assert.strictEqual(decodeXmlEntities(''), '');
    });

    void it('decodes named XML entities', () => {
      assert.strictEqual(
        decodeXmlEntities('&lt;tag attr=&quot;a&apos;b&quot;&gt;x &amp; y'),
        `<tag attr="a'b">x & y`,
      );
    });

    void it('decodes decimal, lowercase #x, and uppercase #X hex entities consistently', () => {
      // Aligns edmx-parser and form-layout on the #(?:x|X) hex pattern so both
      // parsers handle uppercase &#X...; references identically.
      assert.strictEqual(
        decodeXmlEntities('&#65;&#97;&#x42;&#x62;&#X43;&#X63;&#x1F600;'),
        'AaBbCc\u{1F600}',
      );
    });

    void it('preserves unknown or out-of-range numeric entities verbatim', () => {
      assert.strictEqual(
        decodeXmlEntities('&unknown;&#x110000;&#99999999;'),
        '&unknown;&#x110000;&#99999999;',
      );
    });
  });

  void describe('stripXmlComments', () => {
    void it('returns input unchanged when no comment markers exist', () => {
      const xml = '<Root><Item Name="A" /></Root>';
      assert.strictEqual(stripXmlComments(xml), xml);
    });

    void it('removes standard and nested XML comments iteratively', () => {
      assert.strictEqual(
        stripXmlComments('<A><!-- one --><B /><!-- two --></A>'),
        '<A><B /></A>',
      );
      assert.strictEqual(
        stripXmlComments('<A><!<!-- inner -->-- outer --><B /></A>'),
        '<A><B /></A>',
      );
    });
  });

  void describe('findXmlTagEnd', () => {
    void it('ignores > characters inside double- and single-quoted attribute values', () => {
      const xml = `<Control Label="a > b" Hint='c > "d" > e' FieldName="System.Title" />`;
      const end = findXmlTagEnd(xml, '<Control'.length);
      assert.strictEqual(end, xml.length - 1);
      assert.strictEqual(xml[end], '>');
    });

    void it('returns -1 when no unquoted closing > exists', () => {
      assert.strictEqual(findXmlTagEnd('<Control FieldName="a > b', 8), -1);
      assert.strictEqual(findXmlTagEnd('<Control FieldName="ok"', 8), -1);
    });
  });

  void describe('scanXmlAttributes', () => {
    void it('scans double-quoted, single-quoted, namespaced, and entity-encoded attributes', () => {
      const xml = `<Control xml:lang = "en-US" FieldName='System.&amp;&#x49;&#X64;' Visible="false" />`;
      const attrs: Array<[string, string]> = [];
      scanXmlAttributes(xml, '<Control'.length, xml.length - 2, (name, val) => {
        attrs.push([name, val]);
      });

      assert.deepStrictEqual(attrs, [
        ['xml:lang', 'en-US'],
        ['FieldName', 'System.&Id'],
        ['Visible', 'false'],
      ]);
    });

    void it('skips malformed, bare, and unquoted attributes without throwing', () => {
      const xml = `<Control 123="bad" bareAttr unquoted=val FieldName="System.Title" trailing=`;
      const attrs: Array<[string, string]> = [];
      scanXmlAttributes(xml, '<Control'.length, xml.length, (name, val) => {
        attrs.push([name, val]);
      });

      assert.deepStrictEqual(attrs, [['FieldName', 'System.Title']]);
    });

    void it('stops safely on unclosed attribute quotes and enforces the end boundary guard', () => {
      const unclosed = `<Control FieldName="System.Title" Broken="unclosed`;
      const unclosedAttrs: Array<[string, string]> = [];
      scanXmlAttributes(
        unclosed,
        '<Control'.length,
        unclosed.length,
        (name, val) => {
          unclosedAttrs.push([name, val]);
        },
      );
      assert.deepStrictEqual(unclosedAttrs, [['FieldName', 'System.Title']]);

      // Closing quote exists later in the string, but at or past `end` — must not read past `end`.
      const beyondEnd = `<Control FieldName="System.Title" Broken="cuts off><Next Attr="later" />`;
      const tagEnd = beyondEnd.indexOf('>');
      const boundedAttrs: Array<[string, string]> = [];
      scanXmlAttributes(beyondEnd, '<Control'.length, tagEnd, (name, val) => {
        boundedAttrs.push([name, val]);
      });
      assert.deepStrictEqual(boundedAttrs, [['FieldName', 'System.Title']]);
    });
  });
});
