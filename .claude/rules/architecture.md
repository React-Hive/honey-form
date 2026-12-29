---
paths:
  - "src/**/*.{ts,tsx}"
---

# Architecture

How `@react-hive/honey-form` is put together, from the engine hook down to a single field's value lifecycle.
Function names are given instead of line numbers; use grep.

## 1. Module map

| Module | Role | Depends on |
| --- | --- | --- |
| `src/hooks/internal/use-form.ts` | The engine. Owns all React state and refs, builds the `HoneyFormApi` object. | field, helpers, use-form-defaults, use-unsubmitted-form |
| `src/hooks/use-honey-form.ts` | Root form. Resolves initial fields from `fields` config + defaults, registers with `MultiHoneyFormsContext`. | use-form, field, helpers, components (context only) |
| `src/hooks/use-child-honey-form.ts` | Child form bound to a parent `nestedForms` field. Seeds defaults from `parentField.displayValue[formIndex]`, registers in `parentField.__meta__.childForms`. | use-form, field, helpers |
| `src/hooks/use-multi-honey-forms.ts` | Holds an array of `HoneyFormApi` and fans out validate/submit/reset. | types only |
| `src/field.ts` | `createFormField` plus every pure state transition (`getNext*`), validator execution, dependent/skip/scheduled processing, and `getNextFieldsState` (the per-change pipeline). | validators, helpers |
| `src/validators.ts` | Regex validators per interactive type, `required`, `min`/`max`/`minMax` (value and length), date-range validator factories. | helpers (`isObjectField`) |
| `src/helpers.ts` | Iteration helpers, field type guards, `getFormValues` / `getFormSubmitValues` / `getFormErrors`, child-form registry, qs/ls serialization and storage. | constants, init |
| `src/filters.ts`, `src/formatters.ts` | Public factories users pass as `filter` / `formatter`. | types only |
| `src/components/*` | Context providers and render-prop wrappers around the hooks. No logic of their own beyond `onSubmit` wiring and add/remove of dynamic fields. | hooks |
| `src/types/*` | All types. `types.ts`: execution context, validator/filter/formatter signatures, field configs, `FormOptions`/`HoneyFormOptions`/`ChildHoneyFormOptions`, callback types. `api.types.ts`: `HoneyFormApi`, `MultiHoneyFormsApi`. `field.types.ts`: field type unions, `HoneyFormFieldMode`, error types, DOM prop types. | - |

Everything in `src/index.ts` is public, including `helpers.ts`. Renaming an exported helper is an API change.

## 2. The engine: `useForm`

`useForm<ParentForm, ParentFieldName, Form, FormContext>(options: FormOptions)` is generic over an optional
parent so the same code serves root and child forms. Key pieces:

- **State:** `formFields` (React state), `formState` (`isValidating`, `isSubmitting`), and a `rerenderForm`
  reducer that renders the form for a change neither holds: a child form's change flipping this form's dirty,
  valid or submitted flag (section 7).
- **Refs mirroring state:** `formFieldsRef`, `formValuesRef`, `formSubmitValuesRef`, `formErrorsRef`,
  `dirtyChildFormsRef`, `isDirtyFieldRemovedRef`, `isFormValidRef`, `isFormSubmittedRef`, `totalFormSubmissionsRef`,
  `formFieldsValidationControllerRef` (per-field `AbortController`), debounce timer refs.
- **Invariant:** every mutation does `formFieldsRef.current = next; setFormFields(next);`. Callbacks created
  with empty `useCallback` deps read the ref, so they stay stable and still see fresh data.
- **API object:** returned with getters (`get formFields()`, `get isFormDirty()`, ...) backed by the refs. This
  is deliberate: `MultiHoneyForms` stores API objects in its own state, and getters keep them live without
  re-registering.
- **Initial fields:** `initialFormFieldsStateResolver` is injected by the public hooks. Root forms map
  `fields` config through `createFormField`, applying `formDefaultsRef` over `fieldConfig.defaultValue`.
  Child forms additionally prefer the value found in the parent field at `formIndex`.
- **`resetForm(newDefaults?)`** merges new defaults into `formDefaultsRef`, aborts in-flight validators, and
  re-runs the resolver, setting the result to `formFieldsRef` at once so a child form's parent field is validated
  with the reset values. A child form's reset also calls `markFormChanged` on the parent, clean by then. It
  also removes the localStorage entry when `storage === 'ls'`. The resolver is that of the last start
  (`initialFormFieldsStateResolverRef`): the first render's, or a child form's from its parent's last reset.

Two internal wrappers sit around every change:

- `formChangeProcessor(initiatorFieldName, fn, skipOnChange)` runs `fn`, persists submit values to storage
  (root forms only), then invokes form-level `onChange(submitValues, { formFields, formValues, formContext,
  parentField, formErrors })` with debounce from the field's `onChangeDebounce` or the form's.
- `formFieldChangeProcessor(fieldName, fn)` runs `fn`, then schedules the field-level `config.onChange`
  with `normalizedValue` (or child-form values for `nestedForms`) through `setTimeout`, always, even at 0ms.

## 3. Field model

### Field types

| Kind | `type` values | Bound props | Notes |
| --- | --- | --- | --- |
| Interactive | `string`, `numeric`, `number`, `email` | `field.props` (spread onto `<input>`) | Only kind that supports `filter`, `formatter`, `formatOnBlur`, `submitFormattedValue`, `trimStart`, `min`/`max`. |
| Passive | `checkbox`, `radio`, `file` | `field.passiveProps` | `checkbox` binds `checked`; `file` reads `e.target.files`; `radio` reads `e.target.value` and expects `value` set on the input by the user. |
| Object | `object` | none, call `field.setValue(obj)` | `allowEmptyArray`, `allowEmptyArrayValues` affect `required`. |
| Nested forms | `nestedForms` | none | Value is an array of child forms. See section 7. |
| Polymorphic | `polymorphic` | none | Config exists, no built-in type validator; only `required` and custom `validator` run. |

Type guards live in `helpers.ts`: `isInteractiveField`, `isPassiveField`, `isObjectField`,
`isNestedFormsField`, `isPolymorphicField`. Use them instead of comparing `config.type` strings.

### Props produced for interactive fields

`getInteractiveFormFieldProps` in `field.ts` builds: `ref`, `type` (only for email/checkbox/radio/file),
`name`, `value` (string, `''` for nil), `inputMode` (`numeric`, `decimal`, `email`), `onChange`
(validates only when `mode === 'change'`, formats unless `formatOnBlur`), `onBlur` (added when
`mode === 'blur'` or `formatOnBlur`; skipped for `readOnly` inputs), `aria-required`, `aria-invalid`,
`aria-busy`. `config.props` is spread last and can override any of these.

### Value lifecycle on a field object

| Property | Meaning | Set by |
| --- | --- | --- |
| `defaultValue` | Effective default (form-level `defaults` win over `fieldConfig.defaultValue`; either may be a lazy `() => value`). | `createFormField` |
| `rawValue` | Value after `trimStart` and `filter`, before `formatter`. | `getNextFormFieldState` |
| `displayValue` | `rawValue` after `formatter`. Bound to `props.value`. `formValues` is a map of these. | `getNextFormFieldState` |
| `normalizedValue` | Type-normalized value (`number` -> JS number, commas stripped). Present only when validation passed; `undefined` when `errors.length > 0` or when validation was skipped via `getNextErrorsFreeField`. | `getNextValidatedField`, `getNextErredField` |
| `initialNormalizedValue` | The value `isDirty` compares with: a snapshot at creation, moved by a successful submission and by a `dirty: false` set of a field that is not dirty. | `createFormField`, `resetValue` with a new default, `getNextAcceptedField` |
| `errors` | `HoneyFormFieldError[]`, `type` in `required`, `invalid`, `min`, `max`, `minMax`, `server`. | validators, `addErrors`, `setFormErrors` |
| `isDirty` | Whether `normalize(rawValue)` differs from `initialNormalizedValue`, independent of validation state (`checkIsFieldDirty`). An empty string equals no value in an interactive field, and `false` equals no value in a checkbox; the rest is compared by reference. | `getNextFormFieldState`, `getNextResetField` |
| `isValidating` | True while a Promise validator is pending. | `getNextAsyncValidatingField` / `getNextAsyncValidatedField` |
| `__meta__` | `{ formFieldsRef, validationScheduled, markFormChanged, childForms }`. Mutable on purpose; `markFormChanged` is the owning form's, for its child forms to call. | `createFormField`, `scheduleFieldValidation`, child-form registry |

Field methods (`setValue`, `pushValue`, `removeValue`, `resetValue`, `addError(s)`, `clearErrors`, `validate`,
`focus`, `getChildFormsValues`) are closures over the engine callbacks passed into `createFormField`.
`resetValue(options?)` writes an explicit `options.defaultValue` (even `undefined`) to `formDefaultsRef`, then calls
`setFieldValue` with the resolved default and the internal options `reset: true`, `dirty: false`, no child-form
propagation, plus `defaultValue` when one was given. `getNextFieldsState` handles both: `defaultValue` patches
`config.defaultValue`, `defaultValue`, and `initialNormalizedValue` from the filtered value it already computed;
`reset` skips validation entirely (even when the field has errors), clears errors, aborts the field's in-flight async
validation controller, and derives `normalizedValue` from the filtered value the way `createFormField` does. Like
`resetForm`, a reset never surfaces validation errors; the field is validated on the next change or form validation.
A reset costs no extra render, `getFormValues` pass, or filter run.

### Submit values vs form values

- `getFormValues(fields)` returns `displayValue` for every field. This is `api.formValues`.
- `getFormSubmitValues(parentField, formContext, fields)` returns `normalizedValue` for interactive fields
  (unless `submitFormattedValue`), `displayValue` for everything else, recurses into registered child forms,
  and drops fields whose `skip()` returns true. This is `api.formSubmitValues` and what `onSubmit` receives.

## 4. The change pipeline

`setFieldValue(fieldName, value, { validate, dirty, format, shouldSetChildFormsValues, defaultValue })` in `use-form.ts`
calls `getNextFieldsState` in `field.ts`, which does, in order:

1. `trimStart` (interactive fields, default on) then `config.filter`.
2. `resetDependentFields` - every other field whose `dependsOn` matches (string, array, or predicate
   `(initiatorFieldName, value, ctx) => boolean`) is reset to `undefined`, or to its default when
   `resetOnDependencyToDefault` is true. Recurses through chains, guarding against cycles with
   `initiatorFieldName`.
3. If `reset`: abort the field's validation controller, clear errors (`getNextErrorsFreeField`, plus
   `getNextAsyncValidatedField` when a validation was in flight) and set `normalizedValue` to the normalized filtered
   value. Else if `validate`: `executeFieldValidator` (section 5). Else `getNextErrorsFreeField`. `validate` is forced
   true when the field already has errors, and forced false when `config.mode === 'submit'` or on reset.
4. `getNextFormFieldState` - apply `formatter` (when `format` is true), refresh `props.value` /
   `passiveProps.checked`, set `rawValue`, `displayValue` and `isDirty`. The fields step 2 reset have theirs from
   `getNextResetField`.
5. With `dirty: false`, `getNextAcceptedFields` moves the `initialNormalizedValue` of the fields that were not dirty
   before the change.
6. `processSkippableFields` - clear errors on any field whose `skip(ctx)` returns true.
7. `processScheduledFieldsValidation` - re-validate fields flagged through `scheduleValidation` (used by the
   date-range validators to keep "from" and "to" consistent), then clear the flag.

Before the pipeline, `setFieldValue` clears `isFormValid`/`isFormSubmitted`. After it, `setFieldValue` propagates
array values into mounted child forms (`childForm.setFormValues(value[i], { validate, dirty })`, asserting
lengths match). A child form then, once `formFieldsRef` holds the new fields, calls
`parentField.__meta__.markFormChanged` (section 7) and re-validates the parent field synchronously when the field's error state changed or `alwaysValidateParentField` is set, so the parent renders in
the same pass.

`setFormValues(partial, options)` runs the same steps per field but inline in `use-form.ts` (filter,
`resetDependentFields` unless `skipResetDependentFields`, `executeFieldValidator` unless `validate: false`,
`getNextFormFieldState`, then `getNextAcceptedFields` with `dirty: false`, and one `processSkippableFields`). Options: `validate`, `updateDirtyValues`
(false leaves the fields dirty before the call alone), `dirty`, `clearAll` (reset everything first), `skipOnChange`,
`skipResetDependentFields`. It does not run scheduled validations.

## 5. Validation

### Per-field, synchronous path (`executeFieldValidator`)

1. `normalizeFieldValue` (only `number` has a normalizer).
2. Type validator from `INTERACTIVE_FIELD_TYPE_VALIDATORS_MAP` / `PASSIVE_FIELD_TYPE_VALIDATORS_MAP`
   (`numeric`: `/^\d+$/`; `number`: sign/decimal/maxFraction regex; `email`: RFC-ish regex; others always
   true). Object, nestedForms and polymorphic fields skip this step. A failing type validator stops here.
3. Built-ins: `requiredBuiltInFieldValidator` for all kinds, then for interactive fields
   `min`/`max`/`minMax` value validators (only `type: 'number'`) and length validators (`string`, `email`,
   `numeric`). `min`/`max` may be functions of the execution context.
4. Custom `config.validator(value, ctx)`. `ctx` extends the execution context with `fieldConfig`, `signal`,
   `scheduleValidation`. Return `true`, `false`, a message (string or `ReactElement`), or
   `HoneyFormFieldError[]`. A Promise result marks the field `isValidating`, sets `aria-busy`, and resolves
   later through `field.addErrors` and `finishFieldAsyncValidation`. Each run aborts the previous controller
   for that field, as do `resetValue` and `resetForm`. An aborted run's result is still applied when it settles, so
   validators are expected to return `true` once `signal.aborted`; rejections named `CanceledError` (axios) or
   `AbortError` (fetch) are ignored.
5. `getNextValidatedField` folds results into `errors`, sets `aria-invalid`, and sets `normalizedValue` only
   when there are no errors.

Error message resolution order: `config.errorMessages.<type>` (value or function of context; `min`/`max`/
`minMax` also receive the constraint value) then the built-in English default.

### Whole form (`validateForm`)

`validateForm({ targetFields, excludeFields, shouldSetErrors })` is async. For every field (sequentially,
via `mapFormFieldsAsync`) it: skips excluded or non-target fields, clears errors on `skip()` fields, awaits
`runChildFormsValidation` (parallel over registered child forms), then awaits `executeFieldValidatorAsync`
which mirrors the sync path but `await`s Promise validators and turns rejections into their message.
`server`-type errors do not make the form invalid. With `shouldSetErrors: false` the result is computed
without touching field state. `onAfterValidate(ctx)` fires after every run. `isFormValid` reflects the
last run and is cleared by any subsequent `setFieldValue`, including one in a child form.

### Submit (`submitForm(handler?)`)

Asserts a handler or `onSubmit` exists, sets `isValidating`, runs `validateForm()`, and if valid sets
`isSubmitting`, computes submit values, and awaits `handler(values, { formContext, setFormServerErrors })`.
A returned `HoneyFormServerErrors` map (field -> messages) is converted to `type: 'server'` errors via
`setFormErrors`. Otherwise the form is marked submitted, `resetAfterSubmit` is honored or `acceptFormChanges` takes
the current values, those of the dirty child forms included, as the ones later changes are compared with, and the
localStorage entry is removed. The values are those held as the handler ends, so a field the handler sets itself
leaves the form clean. A handler that catches its own error and returns nothing reads as a successful submission. `totalFormSubmissions` increments on every valid submission attempt.
`isFormSubmitAllowed` is false while defaults are fetching, any field is async-validating, or the form is
validating/submitting.

## 6. Defaults and external values

`useFormDefaults` handles the `defaults` option:

- Object form: copied into `formDefaultsRef` at init. When `readDefaultsFromStorage` and `name` and
  `storage` are set, stored values are merged over it.
- Function form `({ formContext, signal }) => Promise<Partial<Form>>`: runs in an effect, exposes
  `isFormDefaultsFetching` / `isFormDefaultsFetchingErred`, aborts on unmount, and re-runs when `context`
  changes unless `refetchDefaultsOnContextChange: false`. Resolved values are applied with
  `setFormValues(values, { validate: false, dirty: false, skipOnChange: true, skipResetDependentFields: true })`.

The `values` option is a controlled-ish sync: an effect calls `setFormValues(values, { validate:
validateValues, updateDirtyValues: !skipSyncDirtyFields, dirty: false, skipOnChange: true,
skipResetDependentFields: true })` whenever the reference changes. Callers must memoize `values` and
`context`.

## 7. Nested forms

- Parent declares `items: { type: 'nestedForms', defaultValue: [...] }`. `formFields.items.displayValue` is
  the array the UI maps over; each rendered child gets `formIndex` and `parentField={formFields.items}`.
- `useChildHoneyForm` (or `ChildHoneyForm`) creates a full `useForm` instance whose initial field values come
  from `parentField.displayValue[formIndex]`, then `registerChildForm(parentField, { formId, formFieldsRef,
  submitForm, validateForm, setFormValues })` pushes into `parentField.__meta__.childForms`. Unmount
  unregisters by `formId` (from React `useId`).
- A parent's reset replaces its fields, `__meta__` and its empty registry included. A child form left mounted sees
  another `parentField.__meta__` in its next render and, in that render, starts again from the new field's
  `displayValue[formIndex]` over the defaults it was given (`restartForm`), telling the parent nothing. Its effect
  then registers it with the new field. All the children do so in one commit, which keeps `childForms` in their
  order; carrying the old registry over would not, as a removed row a reset brings back would be registered last.
- `parentField.getChildFormsValues()` reads live values from every registered child (recursively for nested
  `nestedForms`); before any child mounts it returns `displayValue`. `validateField` and
  `getFormSubmitValues` on the parent use this, so parent-level `validator`s see current child data.
- `pushValue(item)` appends to the parent array without touching mounted children; `removeValue(index)`
  rebuilds the array from `getChildFormsValues()` minus one entry. Children re-key on their own `id`.
- `parentField.setValue(array)` propagates into mounted children, passing its `dirty`, and asserts
  `array.length === childForms.length`. `setFormValues` on the parent does not reach mounted children (checked at
  8.18.0).
- A child form's change is a change of every form above it. `markFormChanged({ childFormId, isChildFormDirty,
  acceptChildFormChanges, keepFormStates })` clears the form's `isFormValid`/`isFormSubmitted` unless
  `keepFormStates`, keeps the child in `dirtyChildFormsRef` while it is dirty, calls `rerenderForm` only when one of
  the form's flags flips, and passes the change up. A child calls it from `setFieldValue`, `resetForm` and
  `setFormValues`, there with `keepFormStates` for `dirty: false` (its defaults and `values` sync). It runs within
  the child's update, once its `formFieldsRef` holds the change, so every form renders once per change; the render
  counts are pinned in `components/__tests__/honey-form.nested-forms.spec.tsx`.
- `isFormDirty` is `checkIsFormDirty()`: a dirty field, a dirty child form, or a dirty field removed since
  (`isDirtyFieldRemovedRef`). A parent keeps its dirty children itself rather than reading
  `__meta__.childForms`, which a child form leaves on unmounting: one unmounted while dirty stays there until the
  parent is submitted or reset, so the parent errs towards dirty. Submitting the parent calls `acceptChildFormChanges` of each, down to the last.
- Child forms omit `name`, `storage`, `readDefaultsFromStorage`, and gain `alwaysValidateParentField`.
- `ChildHoneyFormForm` renders `<div role="form" data-testid="child-honey-form">`, not a `<form>`, so it can
  nest inside the parent `<form>`.

## 8. Multi forms

`MultiHoneyForms` provides `MultiHoneyFormsContext`; any `useHoneyForm` mounted below it auto-registers via
`addForm` unless `disableFormsManagement`. `useMultiHoneyForms` exposes `forms`, `isAnyFormSubmitting`,
`addForm`, `insertForm`, `replaceForm`, `removeForm`, `clearForms`, `validateForms`, `submitForms`,
`resetForms`. `submitForms` calls each form's `submitForm` with a collecting handler and invokes the
multi-level `onSubmit(formsData, { formContext })` only when every form validated.

## 9. Storage (`storage: 'qs' | 'ls'`)

- Requires `name`. Only root forms persist (the check is `!parentField`).
- On every change the submit values are serialized by `serializeForm`: per-field `config.serializer`,
  nested objects stringified, then `btoa(encodeURI(JSON))`. `qs` writes `?<name>=<blob>` with
  `history.replaceState` (`replaceHistoryState`), keeping `history.state` - React Router's `key`/`idx` - and
  the hash (dev mode warns near browser URL limits); `ls` writes key `honey-form-<name>`.
- Reading (`deserializeForm`) reverses it with per-field `config.deserializer`, ignores unknown keys, and
  returns `undefined` with a warning on corrupt data.
- `createHoneyFormSearchParams(fieldsConfig, formName, values)` runs `serializeForm` over a partial set of
  values and returns `URLSearchParams` holding `<name>=<blob>` - the public way to build a link that opens a
  `qs` form pre-filled, rather than copying the encoding.
- `readDefaultsFromStorage: true` restores automatically at init. With `qs`, the form also follows Back and
  Forward. `init.ts` counts history moves with a `popstate` listener added on importing the package
  (`readHistoryMoveCount()`), so before a router's. In the first render after a move, whichever component's it
  is, `use-form.ts` sees the count moved (`checkedHistoryMoveCount`, render-phase state) and runs
  `checkIsFormBehindHistoryEntry()`: `restoreFormDefaults()` (`use-form-defaults.ts`) puts the
  entry's stored values over the defaults the form was given (`givenFormDefaultsRef` - the object, or what the
  function resolved to), and where they serialize differently from the form's, `resetForm()` applies them in
  that render - no `onChange`, nothing written back. A listener of the form's own only renders it
  (`rerenderForm`) where no render has since (`renderedHistoryMoveCountRef`, set in a layout effect) and its
  values are behind. Restoring in the listener (8.21.0) was too late: React 19 renders a transition started
  in `popstate` at once, so a router's listener rendered the entry's other state beside the form's old values
  first. Where the entry's values serialize the same as the form's (another page of a list it filters),
  nothing renders. Both are pinned in `form-storage.spec.tsx`.
- Without `readDefaultsFromStorage`, for `ls` only, `hasUnsubmittedForm` becomes true when an entry exists and
  `restoreUnsubmittedForm()` loads it through `setFormValues`. The entry is removed on successful submit and on `resetForm`.
- `localStorageCapabilities` from `src/init.ts` guards every `ls` access.

## 10. Components

| Component | Wraps | Render |
| --- | --- | --- |
| `HoneyFormProvider` | `useHoneyForm(props)` into `HoneyFormContext`; children may be a render prop receiving the API. | context only |
| `HoneyFormForm` | `useHoneyFormContext()` | `<form noValidate aria-busy data-testid="honey-form">`, `onSubmit` calls `submitForm().catch(error)` |
| `HoneyForm` | Provider + Form, `formProps` forwarded to the `<form>`, `ref` to the form element. Memoized with `genericMemo`. | |
| `HoneyFormDynamicField` | `addFormField(name, config)` on mount, `removeFormField(name)` on unmount; render prop receives the field. | |
| `ChildHoneyFormProvider` / `ChildHoneyFormForm` / `ChildHoneyForm` / `ChildHoneyFormDynamicField` | Same shape for child forms; the form render prop receives `(childApi, parentApi)`. | `<div role="form" data-testid="child-honey-form">` |
| `MultiHoneyForms` | `useMultiHoneyForms`, context value memoized. | context only |

Context hooks (`useHoneyFormContext`, `useChildHoneyFormContext`, `useMultiHoneyFormsContext`) assert they
are inside their provider.

## 11. Known rough edges

- `FormOptions.mode` is unimplemented (`TODO: IMPLEMENT` in `types.ts`); Oxlint flags the unused destructure.
- `getChildFormsValues` carries a `@ts-expect-error` with a TODO because the return type depends on
  `FieldValue` being an array.
- `ChildHoneyFormFormContent` / `ChildHoneyFormContextValue` have TODOs to pass `ParentForm` through the child
  API type.
- `removeFormField` uses `delete` on computed keys (flagged by Oxlint, intentional).
- `minMaxLengthBuiltInFieldValidator` passes `{ min: maxLength, max: maxLength }` to the custom `minMax`
  message even when `min !== max`. Looks like a bug; confirm with the maintainer before changing.
- `minMaxValueBuiltInFieldValidator` checks `!isUndefined(minValue) && fieldValue > maxValue` for the upper
  bound (should test `maxValue`). Same caveat.
