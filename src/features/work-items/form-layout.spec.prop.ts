import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { parseXmlFormLayout, projectWorkItemFields } from './form-layout.ts';

const fieldRefArb = fc
  .tuple(
    fc.constantFrom('System', 'Microsoft.VSTS.Common', 'Custom', 'WEF_12345'),
    fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,12}$/),
  )
  .map(([ns, leaf]) =>
    ns === 'WEF_12345' ? `${ns}_${leaf}` : `${ns}.${leaf}`,
  );

const controlSpecArb = fc.record({
  fieldName: fieldRefArb,
  visible: fc.boolean(),
  inHiddenGroup: fc.boolean(),
});

function buildXmlForm(
  controls: readonly {
    readonly fieldName: string;
    readonly visible: boolean;
    readonly inHiddenGroup: boolean;
  }[],
): string {
  const parts = controls.map((c) => {
    const visibleAttr = c.visible ? '' : ' Visible="false"';
    const tag = `<Control Type="FieldControl" FieldName="${c.fieldName}"${visibleAttr} />`;
    return c.inHiddenGroup ? `<Group Visible="false">${tag}</Group>` : tag;
  });
  return `<FORM><Layout>${parts.join('')}</Layout></FORM>`;
}

void describe('form-layout property-based tests', () => {
  void it('excludes Visible="false"-only controls, deduplicates visible fields in first-seen order, and keeps visible/hidden disjoint', async () => {
    await fc.assert(
      fc.property(
        fc.array(controlSpecArb, { minLength: 0, maxLength: 30 }),
        (controls) => {
          const xml = buildXmlForm(controls);
          const layout = parseXmlFormLayout(xml);

          // Expected first-seen visible fields (case-insensitive dedup)
          const expectedVisible: string[] = [];
          const visibleLower = new Set<string>();
          for (const ctrl of controls) {
            const isEffectivelyVisible = ctrl.visible && !ctrl.inHiddenGroup;
            if (isEffectivelyVisible) {
              const lower = ctrl.fieldName.toLowerCase();
              if (!visibleLower.has(lower)) {
                visibleLower.add(lower);
                expectedVisible.push(ctrl.fieldName);
              }
            }
          }

          assert.deepStrictEqual(layout.visibleFieldNames, expectedVisible);

          // Zero case-insensitive duplicates in visibleFieldNames
          const lowerVisible = layout.visibleFieldNames.map((f) =>
            f.toLowerCase(),
          );
          assert.strictEqual(new Set(lowerVisible).size, lowerVisible.length);

          // Strictly disjoint with hiddenControlFieldNames
          const lowerHidden = new Set(
            layout.hiddenControlFieldNames.map((f) => f.toLowerCase()),
          );
          for (const f of lowerVisible) {
            assert.strictEqual(lowerHidden.has(f), false);
          }

          // Every field that only appeared hidden must be in hiddenControlFieldNames
          for (const ctrl of controls) {
            const lower = ctrl.fieldName.toLowerCase();
            if (!visibleLower.has(lower)) {
              assert.strictEqual(lowerHidden.has(lower), true);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('parseXmlFormLayout never throws on arbitrary strings and malformed XML', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (raw) => {
        const result = parseXmlFormLayout(raw);
        assert.strictEqual(Array.isArray(result.visibleFieldNames), true);
        assert.strictEqual(Array.isArray(result.hiddenControlFieldNames), true);
        assert.strictEqual(
          result.hasXmlForm,
          result.visibleFieldNames.length > 0 ||
            result.hiddenControlFieldNames.length > 0,
        );
      }),
      { numRuns: 200 },
    );
  });

  void it('projectWorkItemFields satisfies partition (visible ∪ hidden = all), disjointness, value preservation, and idempotency across all modes', async () => {
    const rawFieldsArb = fc
      .array(
        fc.tuple(
          fieldRefArb,
          fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)),
        ),
        { minLength: 0, maxLength: 25 },
      )
      .map((pairs) => Object.fromEntries(pairs));

    const optionsArb = fc.oneof(
      fc.constant(undefined),
      fc.constant({ includeHiddenFields: true }),
      fc.constant({ includeHiddenFields: false }),
      fc
        .array(fieldRefArb, { minLength: 0, maxLength: 6 })
        .map((fields) => ({ fields })),
    );

    await fc.assert(
      fc.property(
        rawFieldsArb,
        fc.option(fc.array(controlSpecArb, { minLength: 0, maxLength: 15 }), {
          nil: undefined,
        }),
        optionsArb,
        (rawFields, maybeControls, options) => {
          const layout =
            maybeControls !== undefined
              ? parseXmlFormLayout(buildXmlForm(maybeControls))
              : undefined;

          const projected = projectWorkItemFields(rawFields, layout, options);

          const inputKeys = Object.keys(rawFields);
          const visibleKeys = Object.keys(projected.fields);
          const hiddenKeys = [...projected.hiddenFieldNames];

          // Count invariant
          assert.strictEqual(projected.hiddenFieldCount, hiddenKeys.length);

          // Disjointness invariant
          const visibleSet = new Set(visibleKeys);
          for (const hidden of hiddenKeys) {
            assert.strictEqual(visibleSet.has(hidden), false);
          }

          // Partition invariant: visible ∪ hidden === all input keys
          assert.strictEqual(
            visibleKeys.length + hiddenKeys.length,
            inputKeys.length,
          );
          assert.deepStrictEqual(
            [...visibleKeys, ...hiddenKeys].sort(),
            [...inputKeys].sort(),
          );

          // Value preservation invariant
          for (const key of visibleKeys) {
            assert.strictEqual(projected.fields[key], rawFields[key]);
          }

          // Idempotency invariant
          const secondPass = projectWorkItemFields(
            projected.fields,
            layout,
            options,
          );
          assert.deepStrictEqual(secondPass.fields, projected.fields);
          assert.strictEqual(secondPass.hiddenFieldCount, 0);
          assert.deepStrictEqual(secondPass.hiddenFieldNames, []);
        },
      ),
      { numRuns: 250 },
    );
  });
});
