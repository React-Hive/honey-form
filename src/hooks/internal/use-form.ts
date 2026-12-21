import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { assert, invokeIfFunction } from '@react-hive/honey-utils';

import { HONEY_FORM_ERRORS } from '../../constants';
import { readHistoryMoveCount } from '../../init';
import {
  createFormField,
  executeFieldValidator,
  executeFieldValidatorAsync,
  getNextAcceptedField,
  getNextAcceptedFields,
  getNextErredField,
  getNextFieldsState,
  getNextErrorsFreeField,
  getNextFormFieldState,
  getNextAsyncValidatedField,
  processSkippableFields,
  resetAllFields,
  resetDependentFields,
} from '../../field';
import {
  warning,
  isInteractiveField,
  isNestedFormsField,
  forEachFormError,
  getFormErrors,
  getFormValues,
  getFormSubmitValues,
  isSkipField,
  iterateFormFields,
  convertServerErrors,
  runChildFormsValidation,
  mapFormFields,
  mapFormFieldsAsync,
  saveFormToStorage,
  removeFormFromLs,
  createHoneyFormSearchParams,
} from '../../helpers';
import { useFormDefaults } from './use-form-defaults';
import { useUnsubmittedForm } from './use-unsubmitted-form';
import type {
  Nullable,
  KeysWithArrayValues,
  FormOptions,
  HoneyFormState,
  HoneyFormBaseForm,
  HoneyFormFieldAddError,
  HoneyFormFieldClearErrors,
  HoneyFormFields,
  HoneyFormFieldPushValue,
  HoneyFormFieldRemoveValue,
  HoneyFormFieldSetValueInternal,
  HoneyFormFieldAddErrors,
  HoneyFormFieldFinishAsyncValidation,
  HoneyFormValidateField,
  HoneyFormAddFormField,
  HoneyFormClearErrors,
  HoneyFormRemoveFormField,
  HoneyFormReset,
  HoneyFormSetFormErrors,
  HoneyFormSetFormValues,
  HoneyFormSubmit,
  HoneyFormValidate,
  HoneyFormErrors,
  HoneyFormFieldsValidationController,
  HoneyFormMarkChanged,
  HoneyFormBaseExecutionContext,
  HoneyFormField,
  HoneyFormServerErrors,
  HoneyFormId,
} from '../../types';

const FORM_DEFAULTS = {};

const INITIAL_FORM_STATE: HoneyFormState = {
  isValidating: false,
  isSubmitting: false,
};

export const useForm = <
  ParentForm extends HoneyFormBaseForm,
  ParentFieldName extends KeysWithArrayValues<ParentForm>,
  Form extends HoneyFormBaseForm,
  FormContext = undefined,
>({
  initialFormFieldsStateResolver,
  mode = 'change',
  fields,
  name: formName,
  parentField,
  defaults = FORM_DEFAULTS,
  readDefaultsFromStorage = false,
  refetchDefaultsOnContextChange = true,
  values: externalValues,
  validateValues: validateExternalValues = true,
  skipSyncDirtyFields = false,
  resetAfterSubmit = false,
  alwaysValidateParentField = false,
  storage,
  context: formContext,
  onAfterValidate,
  onSubmit,
  onChange,
  onChangeDebounce,
}: FormOptions<ParentForm, ParentFieldName, Form, FormContext>) => {
  assert(
    !storage || formName,
    '[@react-hive/honey-form]: The form name is required when any form data storage is used',
  );

  const formId = useId();

  const [formState, setFormState] = useState<HoneyFormState>(INITIAL_FORM_STATE);
  // Renders the form for a change its fields and state do not hold, such as a child form's change
  const [, rerenderForm] = useReducer((renderCount: number) => renderCount + 1, 0);

  const formContextRef = useRef<FormContext>(formContext);
  formContextRef.current = formContext;

  const formFieldsRef = useRef<Nullable<HoneyFormFields<Form, FormContext>>>(null);
  const formValuesRef = useRef<Nullable<Form>>(null);
  const formSubmitValuesRef = useRef<Nullable<Form>>(null);
  const formErrorsRef = useRef<Nullable<HoneyFormErrors<Form>>>(null);
  const formFieldsValidationControllerRef = useRef<HoneyFormFieldsValidationController<Form>>({});
  /**
   * The child forms that are dirty, each with the function that takes its values as the ones its
   * later changes are compared with. One unmounted while dirty stays here, as its change is gone
   * rather than taken back.
   */
  const dirtyChildFormsRef = useRef(new Map<HoneyFormId, () => void>());
  // A dirty field removed from the form is not among the fields to tell its change from
  const isDirtyFieldRemovedRef = useRef(false);
  const isFormValidRef = useRef(false);
  const isFormSubmittedRef = useRef(false);
  const totalFormSubmissionsRef = useRef(0);
  const onChangeFormTimeoutIdRef = useRef<Nullable<number>>(null);
  const onChangeFieldsTimeoutIdRef = useRef<Record<keyof Form, Nullable<number>>>({} as never);

  const updateFormState = useCallback((newFormState: Partial<HoneyFormState>) => {
    setFormState(prevFormState => ({ ...prevFormState, ...newFormState }));
  }, []);

  const resolveFormFields = (): HoneyFormFields<Form, FormContext> => {
    const formFields = formFieldsRef.current;
    assert(formFields, HONEY_FORM_ERRORS.emptyFormFieldsRef);

    return formFields;
  };

  /**
   * Whether any value differs from the one it started from, in this form or in a form nested in it.
   */
  const checkIsFormDirty = () =>
    isDirtyFieldRemovedRef.current ||
    dirtyChildFormsRef.current.size > 0 ||
    Object.values(resolveFormFields()).some(
      (formField: HoneyFormField<Form, keyof Form, FormContext>) => formField.isDirty,
    );

  /**
   * Forgets the changes the form's fields do not hold themselves.
   */
  const clearUnheldChanges = () => {
    dirtyChildFormsRef.current.clear();
    isDirtyFieldRemovedRef.current = false;
  };

  /**
   * Takes the current values, those of the child forms included, as the ones later changes are
   * compared with, which leaves the form clean.
   */
  const acceptFormChanges = () => {
    if (!checkIsFormDirty()) {
      return;
    }

    dirtyChildFormsRef.current.forEach(acceptChildFormChanges => acceptChildFormChanges());
    clearUnheldChanges();

    const nextFormFields = mapFormFields(resolveFormFields(), (_, formField) =>
      getNextAcceptedField(formField),
    );

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  };

  /**
   * Applies a change made in this form to the form it is nested in. Called once `formFieldsRef`
   * holds the change, as it says whether this form is dirty after it.
   */
  const markParentFormChanged = (keepFormStates = false) => {
    parentField?.__meta__.markFormChanged({
      childFormId: formId,
      isChildFormDirty: checkIsFormDirty(),
      acceptChildFormChanges: acceptFormChanges,
      keepFormStates,
    });
  };

  /**
   * Applies a change made in one of the child forms to this form, as a field value change of its
   * own, and passes it on to the form this one is nested in.
   *
   * The change is not held by this form's fields, so the form is rendered here, and only when one of
   * its states flips with it. It is called within the child form's update, so both forms are
   * rendered once, together.
   */
  const markFormChanged: HoneyFormMarkChanged = ({
    childFormId,
    isChildFormDirty,
    acceptChildFormChanges,
    keepFormStates,
  }) => {
    const wasFormDirty = checkIsFormDirty();

    if (isChildFormDirty) {
      dirtyChildFormsRef.current.set(childFormId, acceptChildFormChanges);
    } else {
      dirtyChildFormsRef.current.delete(childFormId);
    }

    const isFormStateCleared =
      !keepFormStates && (isFormValidRef.current || isFormSubmittedRef.current);

    if (isFormStateCleared) {
      isFormValidRef.current = false;
      isFormSubmittedRef.current = false;
    }

    if (isFormStateCleared || checkIsFormDirty() !== wasFormDirty) {
      rerenderForm();
    }

    markParentFormChanged(keepFormStates);
  };

  /**
   * Processes form field changes with optional debouncing.
   *
   * This function updates form fields and, if applicable, delays invoking the `onChange` callback
   * using a debouncing mechanism. It also handles query string synchronization if `storage` is set to `'qs'`.
   *
   * @param initiatorFieldName - The name of the field that triggered the change. Used to determine
   *                             a custom-debounced delay `onChangeDebounce` if configured.
   * @param fn - A function that returns the updated form fields after processing the change.
   * @param shouldSkipOnChange - If `true`, applies the changes immediately without debouncing.
   *
   * @returns The updated form fields.
   */
  const formChangeProcessor = (
    initiatorFieldName: Nullable<keyof Form>,
    fn: () => HoneyFormFields<Form, FormContext>,
    shouldSkipOnChange = false,
  ): HoneyFormFields<Form, FormContext> => {
    const nextFormFields = fn();

    if (!parentField) {
      if (storage) {
        const submitValues = getFormSubmitValues(
          parentField,
          formContextRef.current,
          nextFormFields,
        );

        saveFormToStorage(storage, fields, formName, submitValues);
      }
    }

    if (shouldSkipOnChange || !onChange) {
      return nextFormFields;
    }

    if (onChangeFormTimeoutIdRef.current) {
      clearTimeout(onChangeFormTimeoutIdRef.current);
    }

    const initiateOnChange = () => {
      const submitValues = getFormSubmitValues(parentField, formContextRef.current, nextFormFields);

      const formValues = getFormValues(nextFormFields);

      const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
        formValues,
        formFields: nextFormFields,
        formContext: formContextRef.current,
      };

      const formErrors = getFormErrors(nextFormFields);

      onChange(submitValues, {
        ...executionContext,
        parentField,
        formErrors,
      });
    };

    const debounceTime = initiatorFieldName
      ? (nextFormFields[initiatorFieldName].config.onChangeDebounce ?? onChangeDebounce)
      : onChangeDebounce;

    if (debounceTime) {
      onChangeFormTimeoutIdRef.current = window.setTimeout(() => {
        onChangeFormTimeoutIdRef.current = null;

        initiateOnChange();
      }, debounceTime);
    } else {
      initiateOnChange();
    }

    return nextFormFields;
  };

  const formFieldChangeProcessor = (
    fieldName: keyof Form,
    fn: () => HoneyFormFields<Form, FormContext>,
  ) => {
    if (onChangeFieldsTimeoutIdRef.current[fieldName]) {
      clearTimeout(onChangeFieldsTimeoutIdRef.current[fieldName]);
    }

    const nextFormFields = fn();

    const fieldConfig = nextFormFields[fieldName].config;
    if (!fieldConfig.onChange) {
      return nextFormFields;
    }

    const initiateOnChange = () => {
      const formValues = getFormValues(nextFormFields);

      const normalizedValue = isNestedFormsField(fieldConfig)
        ? (nextFormFields[fieldName].getChildFormsValues() as Form[typeof fieldName])
        : nextFormFields[fieldName].normalizedValue;

      fieldConfig.onChange(normalizedValue, {
        formValues,
        formContext: formContextRef.current,
        formFields: nextFormFields,
      });
    };

    onChangeFieldsTimeoutIdRef.current[fieldName] = window.setTimeout(() => {
      onChangeFieldsTimeoutIdRef.current[fieldName] = null;

      initiateOnChange();
    }, fieldConfig.onChangeDebounce ?? 0);

    return nextFormFields;
  };

  const setFormValues = useCallback<HoneyFormSetFormValues<Form>>(
    (
      targetValues,
      {
        validate = true,
        updateDirtyValues = true,
        dirty = true,
        clearAll = false,
        skipOnChange = false,
        skipResetDependentFields = false,
      } = {},
    ) => {
      const formFields = resolveFormFields();

      const nextFormFields = formChangeProcessor(
        null,
        () => {
          let nextFormFields = { ...formFields };

          if (clearAll) {
            nextFormFields = resetAllFields(nextFormFields);
          }

          let formValues = getFormValues(nextFormFields);

          Object.keys(targetValues).forEach((fieldName: keyof Form) => {
            assert(
              fieldName in nextFormFields,
              `[@react-hive/honey-form]: Attempted to set value for non-existent field "${fieldName.toString()}"`,
            );

            if (!updateDirtyValues && formFields[fieldName].isDirty) {
              return;
            }

            const fieldConfig = nextFormFields[fieldName].config;

            if (!skipResetDependentFields) {
              nextFormFields = resetDependentFields(
                {
                  formValues,
                  formContext: formContextRef.current,
                  formFields: nextFormFields,
                },
                fieldName,
              );
            }

            const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
              formValues,
              formContext: formContextRef.current,
              formFields: nextFormFields,
            };

            const filteredValue =
              isInteractiveField(fieldConfig) && fieldConfig.filter
                ? fieldConfig.filter(targetValues[fieldName], executionContext)
                : targetValues[fieldName];

            const nextFormField: HoneyFormField<Form, keyof Form, FormContext> = validate
              ? executeFieldValidator({
                  executionContext,
                  formFieldsValidationControllerRef,
                  fieldName,
                  fieldValue: filteredValue,
                  finishFieldAsyncValidation,
                })
              : getNextErrorsFreeField(nextFormFields[fieldName]);

            nextFormFields[fieldName] = getNextFormFieldState(nextFormField, filteredValue, {
              executionContext,
              shouldFormat: true,
            });
          });

          if (!dirty) {
            nextFormFields = getNextAcceptedFields(formFields, nextFormFields);
          }

          formValues = getFormValues(nextFormFields);

          const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
            formValues,
            formContext: formContextRef.current,
            formFields: nextFormFields,
          };

          nextFormFields = processSkippableFields({
            executionContext,
            parentField,
          });

          return nextFormFields;
        },
        skipOnChange,
      );

      formFieldsRef.current = nextFormFields;
      setFormFields(nextFormFields);

      if (parentField) {
        // Values set without marking the form dirty, such as its defaults, are not a change of the
        // parent form, which only follows whether this form is still dirty
        markParentFormChanged(!dirty);
        parentField.validate();
      }
    },
    [],
  );

  const setFormErrors = useCallback<HoneyFormSetFormErrors<Form>>(formErrors => {
    const formFields = resolveFormFields();

    const nextFormFields = { ...formFields };

    forEachFormError(formErrors, (fieldName, fieldErrors) => {
      if (fieldName in nextFormFields) {
        nextFormFields[fieldName] = getNextErredField(nextFormFields[fieldName], fieldErrors);
      } else {
        warning(`Attempted to set errors for unknown field "${fieldName.toString()}"`, formName);
      }
    });

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  }, []);

  const clearFormErrors = useCallback<HoneyFormClearErrors>(() => {
    const formFields = resolveFormFields();

    const nextFormFields = iterateFormFields(formFields, (_, formField) =>
      getNextErrorsFreeField(formField),
    ) as unknown as HoneyFormFields<Form, FormContext>;

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  }, []);

  const finishFieldAsyncValidation: HoneyFormFieldFinishAsyncValidation<Form> = fieldName => {
    const formFields = resolveFormFields();

    const nextFormFields: HoneyFormFields<Form, FormContext> = {
      ...formFields,
      [fieldName]: getNextAsyncValidatedField(formFields[fieldName]),
    };

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  };

  const setFieldValue: HoneyFormFieldSetValueInternal<Form> = (
    fieldName,
    fieldValue,
    options = {},
  ) => {
    const {
      validate = true,
      dirty = true,
      format = true,
      shouldSetChildFormsValues = true,
      reset = false,
    } = options;

    const formFields = resolveFormFields();

    // Any new field value clears the next form states
    isFormValidRef.current = false;
    isFormSubmittedRef.current = false;

    const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
      formFields,
      formContext: formContextRef.current,
      formValues: getFormValues(formFields),
    };

    let shouldValidateParentField = false;

    const nextFormFields = formChangeProcessor(fieldName, () =>
      formFieldChangeProcessor(fieldName, () => {
        const formField = formFields[fieldName];

        const isFieldPreviouslyErred = formField.errors.length > 0;
        // Validation is deferred when the field's mode is `submit` (validation will only happen on form submission)
        const isValidateOnSubmit = formField.config.mode === 'submit';

        const shouldValidateField =
          !reset && !isValidateOnSubmit && (validate || isFieldPreviouslyErred);

        const nextFormFields = getNextFieldsState(fieldName, fieldValue, {
          executionContext,
          formFieldsValidationControllerRef,
          parentField,
          dirty,
          format,
          // Apply the new default value within the same update, so `isDirty` is computed against it
          ...('defaultValue' in options && {
            defaultValue: options.defaultValue,
          }),
          validate: shouldValidateField,
          finishFieldAsyncValidation,
          reset,
        });

        if (parentField) {
          const isFieldCurrentlyErred = nextFormFields[fieldName].errors.length > 0;

          shouldValidateParentField =
            alwaysValidateParentField || isFieldPreviouslyErred || isFieldCurrentlyErred;
        }

        if (shouldSetChildFormsValues) {
          const fieldConfig = nextFormFields[fieldName].config;

          if (isNestedFormsField(fieldConfig)) {
            const childForms = formField.__meta__.childForms ?? [];

            if (childForms.length) {
              assert(
                Array.isArray(fieldValue),
                '[@react-hive/honey-form]: Expected field value to be an array when setting values for child forms. Received type: ' +
                  typeof fieldValue,
              );

              assert(
                childForms.length === fieldValue.length,
                `[@react-hive/honey-form]: Mismatched length. The number of child forms "${childForms.length}" must match the length of "${fieldValue.length}".`,
              );

              childForms.forEach((childForm, childFormIndex) => {
                childForm.setFormValues(fieldValue[childFormIndex], {
                  validate: shouldValidateField,
                  // A value set without marking this form dirty leaves the child forms clean too
                  dirty,
                });
              });
            }
          }
        }

        return nextFormFields;
      }),
    );

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);

    markParentFormChanged();

    if (parentField && shouldValidateParentField) {
      // The parent field reads this form's values from `formFieldsRef`, so it's validated after them,
      // and within the same update, so the parent form is rendered together with this form
      parentField.validate();
    }
  };

  const clearFieldErrors: HoneyFormFieldClearErrors<Form> = fieldName => {
    const formFields = resolveFormFields();

    const nextFormFields: HoneyFormFields<Form, FormContext> = {
      ...formFields,
      [fieldName]: getNextErrorsFreeField(formFields[fieldName]),
    };

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  };

  const pushFieldValue: HoneyFormFieldPushValue<Form> = (fieldName, value) => {
    const formFields = resolveFormFields();

    setFieldValue(
      fieldName,
      [...(formFields[fieldName].displayValue as []), value] as Form[typeof fieldName],
      {
        shouldSetChildFormsValues: false,
      },
    );
  };

  /**
   * Removes a value from a specific form field that holds an array of values.
   */
  const removeFieldValue: HoneyFormFieldRemoveValue<Form> = (fieldName, formIndex) => {
    const formFields = resolveFormFields();

    const fieldValue = formFields[fieldName]
      .getChildFormsValues()
      .filter((_, index) => index !== formIndex) as Form[typeof fieldName];

    setFieldValue(fieldName, fieldValue, {
      shouldSetChildFormsValues: false,
    });
  };

  const validateField: HoneyFormValidateField<Form> = fieldName => {
    const formFields = resolveFormFields();
    const formValues = getFormValues(formFields);

    const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
      formFields,
      formValues,
      formContext: formContextRef.current,
    };

    const formField = formFields[fieldName];

    const isFieldPreviouslyErred = formField.errors.length > 0;

    let filteredValue: Form[typeof fieldName];

    if (isInteractiveField(formField.config)) {
      filteredValue = formField.config.filter
        ? formField.config.filter(formField.rawValue, executionContext)
        : formField.rawValue;
      //
    } else if (isNestedFormsField(formField.config)) {
      filteredValue = formField.getChildFormsValues() as Form[typeof fieldName];
      //
    } else {
      filteredValue = formField.rawValue;
    }

    const nextFormField = executeFieldValidator({
      executionContext,
      formFieldsValidationControllerRef,
      fieldName,
      finishFieldAsyncValidation,
      fieldValue: filteredValue,
    });

    const nextFormFields: HoneyFormFields<Form, FormContext> = {
      ...formFields,
      [fieldName]: nextFormField,
    };

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);

    if (parentField) {
      const isFieldCurrentlyErred = nextFormFields[fieldName].errors.length > 0;

      if (alwaysValidateParentField || isFieldPreviouslyErred || isFieldCurrentlyErred) {
        // Validated after the new fields are set, as in `setFieldValue`
        parentField.validate();
      }
    }
  };

  const addFormFieldErrors = useCallback<HoneyFormFieldAddErrors<Form>>((fieldName, errors) => {
    const formFields = resolveFormFields();

    if (!(fieldName in formFields)) {
      warning(`Attempted to add errors to unknown field "${fieldName.toString()}"`, formName);
      return;
    }

    const formField = formFields[fieldName];

    const nextFormFields: HoneyFormFields<Form, FormContext> = {
      ...formFields,
      [fieldName]: {
        ...formField,
        errors: [...formField.errors, ...errors],
      },
    };

    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  }, []);

  const addFormFieldError = useCallback<HoneyFormFieldAddError<Form>>(
    (fieldName, error) => addFormFieldErrors(fieldName, [error]),
    [],
  );

  const {
    formDefaultsRef,
    restoreFormDefaults,
    isFormDefaultsFetching,
    isFormDefaultsFetchingErred,
  } = useFormDefaults({
    defaults,
    formName,
    storage,
    fields,
    formContext: formContextRef.current,
    readFromStorage: readDefaultsFromStorage,
    refetchOnContextChange: refetchDefaultsOnContextChange,
    onFetchSucceed: values => {
      setFormValues(values, {
        validate: false,
        dirty: false,
        skipOnChange: true,
        skipResetDependentFields: true,
      });
    },
  });

  const { hasUnsubmittedForm, restoreUnsubmittedForm } = useUnsubmittedForm({
    formName,
    storage,
    fields,
    readDefaultsFromStorage,
    onRestore: values => {
      setFormValues(values);
    },
  });

  const addFormField = useCallback<HoneyFormAddFormField<Form, FormContext>>(
    (fieldName, fieldConfig) => {
      const formFields = resolveFormFields();
      if (fieldName in formFields) {
        warning(`Form field "${fieldName.toString()}" is already present`, formName);
      }

      const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
        formFields,
        formContext: formContextRef.current,
        formValues: getFormValues(formFields),
      };

      const nextFormFields: HoneyFormFields<Form, FormContext> = {
        ...formFields,
        [fieldName]: createFormField(
          fieldName,
          fieldConfig,
          {
            executionContext,
            formFieldsRef,
            formDefaultsRef,
          },
          {
            setFieldValue,
            clearFieldErrors,
            validateField,
            pushFieldValue,
            removeFieldValue,
            addFormFieldErrors,
            markFormChanged,
          },
        ),
      };

      formFieldsRef.current = nextFormFields;
      setFormFields(nextFormFields);
    },
    [],
  );

  /**
   * Removes a form field from the current form state.
   *
   * This function clears the default value of the specified field and removes it
   * from the form fields. The form's internal state and references are updated accordingly.
   *
   * @template Form - The type representing the structure of the entire form.
   *
   * @param fieldName - The name of the field to be removed from the form.
   */
  const removeFormField = useCallback<HoneyFormRemoveFormField<Form>>(fieldName => {
    // Clearing the default field value
    delete formDefaultsRef.current[fieldName];

    if (resolveFormFields()[fieldName]?.isDirty) {
      isDirtyFieldRemovedRef.current = true;
    }

    setFormFields(formFields => {
      const nextFormFields = { ...formFields };
      //
      delete nextFormFields[fieldName];
      //
      formFieldsRef.current = nextFormFields;
      return nextFormFields;
    });
  }, []);

  /**
   * Validates the form fields based on the specified target or excluded field names.
   *
   * This function performs asynchronous validation for the form fields, either targeting
   * specific fields for validation `targetFields` or excluding certain fields `excludeFields`.
   * If neither option is provided, all fields in the form will be validated. It handles validation
   * for both the current form and any child forms.
   *
   * The function skips validation for fields that should not be validated based on the provided
   * parameters, skippable conditions, or form context (e.g., hidden or disabled fields).
   *
   * @param [options] - Optional object containing validation options.
   *
   * @returns A promise that resolves to `true` if all validations pass (i.e., no errors),
   *  and `false` if any validation errors are found.
   *
   * @throws {Error} - Throws an error if `formFieldsRef` is empty or undefined, indicating missing form field references.
   *
   * @remarks
   * - The function checks for validation errors in child forms as well. If any child forms have errors, validation fails.
   * - Fields marked to be skipped via `excludeFields` or skippable based on the form's context or specific logic will not be validated.
   * - Validation errors labeled as `server` errors will not prevent the form from being considered valid.
   */
  const validateForm = useCallback<HoneyFormValidate<Form>>(
    async ({ targetFields, excludeFields, shouldSetErrors = true } = {}) => {
      const formFields = resolveFormFields();

      // Variable to track if any errors are found during validation
      let isFormErred = false;

      const formValues = getFormValues(formFields);

      const executionContext: HoneyFormBaseExecutionContext<Form, FormContext> = {
        formFields,
        formValues,
        formContext: formContextRef.current,
      };

      const nextFormFields = await mapFormFieldsAsync(formFields, async (fieldName, formField) => {
        const isTargetFieldValidation = targetFields?.length
          ? targetFields.includes(fieldName)
          : true;

        const isExcludeFieldFromValidation = excludeFields
          ? excludeFields.includes(fieldName)
          : false;

        if (isExcludeFieldFromValidation || !isTargetFieldValidation) {
          return formField;
        }

        if (
          isSkipField({
            executionContext,
            parentField,
            fieldName,
          })
        ) {
          return getNextErrorsFreeField(formField);
        }

        const hasChildFormsErrors = await runChildFormsValidation(formField);
        if (hasChildFormsErrors) {
          isFormErred = true;
        }

        const { nextField, fieldErrors } = await executeFieldValidatorAsync({
          executionContext,
          formFieldsValidationControllerRef,
          parentField,
          fieldName,
          shouldSetErrors,
        });

        isFormErred ||= fieldErrors.some(fieldError => fieldError.type !== 'server');

        return nextField;
      });

      isFormValidRef.current = !isFormErred;

      // Set the new `nextFormFields` value to the ref to access it at getting normalized values at submitting
      formFieldsRef.current = nextFormFields;
      setFormFields(nextFormFields);

      if (onAfterValidate) {
        await onAfterValidate({
          isFormErred,
          formContext: formContextRef.current,
          formFields: nextFormFields,
          formValues: getFormValues(nextFormFields),
          formErrors: getFormErrors(nextFormFields),
        });
      }

      return !isFormErred;
    },
    [onAfterValidate],
  );

  /**
   * Validates the form fields, updating the form state to reflect validation progress and status.
   *
   * This function provides an outer wrapper around the internal `validateForm` function, adding
   * state management to signal when validation is in progress (`isValidating`).
   *
   * @param [validateOptions] - Optional validate options.
   *
   * @returns A promise that resolves to `true` if all validations pass (i.e., no errors),
   *  or `false` if any validation errors are found.
   */
  const outerValidateForm = useCallback<HoneyFormValidate<Form>>(
    async validateOptions => {
      try {
        // Update the form state to indicate that validation is in progress
        updateFormState({
          isValidating: true,
        });

        return await validateForm(validateOptions);
      } finally {
        // Ensure the form state is updated to reflect that validation is complete, regardless of the result
        updateFormState({
          isValidating: false,
        });
      }
    },
    [validateForm],
  );

  /**
   * The resolver the form was last started with. That of a child form holds the value its parent
   * field had then, which is what the child form is reset to: the field's value changes since, with
   * the values typed into the child forms, as when one of them is removed.
   */
  const initialFormFieldsStateResolverRef = useRef(initialFormFieldsStateResolver);

  const getInitialFormFieldsState = (resolver = initialFormFieldsStateResolver) =>
    resolver({
      formFieldsRef,
      formDefaultsRef,
      setFieldValue,
      clearFieldErrors,
      validateField,
      pushFieldValue,
      removeFieldValue,
      addFormFieldErrors,
      markFormChanged,
      formContext: formContextRef.current,
    });

  /**
   * Starts the form again from its defaults, telling nothing to the form it is nested in.
   */
  const restartForm = () => {
    clearUnheldChanges();
    isFormValidRef.current = false;
    isFormSubmittedRef.current = false;

    // Abort all ongoing validation requests
    Object.values(formFieldsValidationControllerRef.current).forEach(controller =>
      controller.abort(),
    );

    formFieldsValidationControllerRef.current = {};

    const nextFormFields = getInitialFormFieldsState(initialFormFieldsStateResolverRef.current);

    // Set to the ref at once, so the parent field is validated with the reset values
    formFieldsRef.current = nextFormFields;
    setFormFields(nextFormFields);
  };

  const resetForm = useCallback<HoneyFormReset<Form>>(newFormDefaults => {
    if (newFormDefaults) {
      formDefaultsRef.current = {
        ...formDefaultsRef.current,
        ...newFormDefaults,
      };
    }

    restartForm();

    if (parentField) {
      markParentFormChanged();
      parentField.validate();
    }

    if (formName && storage === 'ls') {
      removeFormFromLs(formName);
    }
  }, []);

  const setFormServerErrors = (serverErrors: HoneyFormServerErrors<Form>) => {
    if (Object.keys(serverErrors).length) {
      setFormErrors(
        convertServerErrors(serverErrors, (_, fieldErrors) =>
          fieldErrors.map(errorMsg => ({
            type: 'server',
            message: errorMsg,
          })),
        ),
      );
    }
  };

  const submitForm = useCallback<HoneyFormSubmit<Form, FormContext>>(
    async formSubmitHandler => {
      assert(formFieldsRef.current, HONEY_FORM_ERRORS.emptyFormFieldsRef);
      assert(formSubmitHandler || onSubmit, HONEY_FORM_ERRORS.submitHandlerOrOnSubmit);

      try {
        updateFormState({
          isValidating: true,
        });

        const isFormValid = await validateForm();

        if (isFormValid) {
          // Only submitting the form can clear the dirty state
          updateFormState({
            isValidating: false,
            isSubmitting: true,
          });

          const submitValues = getFormSubmitValues(
            parentField,
            formContextRef.current,
            formFieldsRef.current,
          );

          const submitHandler = formSubmitHandler || onSubmit;

          const serverErrors = await submitHandler(submitValues, {
            formContext,
            setFormServerErrors,
          });

          if (serverErrors && Object.keys(serverErrors).length) {
            setFormServerErrors(serverErrors);
          } else {
            isFormSubmittedRef.current = true;

            if (resetAfterSubmit) {
              return resetForm();
            } else {
              acceptFormChanges();

              if (formName && storage === 'ls') {
                removeFormFromLs(formName);
              }
            }
          }

          totalFormSubmissionsRef.current += 1;
        }
      } finally {
        updateFormState({
          isValidating: false,
          isSubmitting: false,
        });
      }
    },
    [validateForm, onSubmit],
  );

  const [formFields, setFormFields] = useState(getInitialFormFieldsState);
  //
  formFieldsRef.current = formFields;

  const parentFieldMeta = parentField?.__meta__;
  /**
   * The metadata of the parent field the form was last started from. A reset of the parent form
   * replaces its fields, metadata included, so a child form left mounted through it is started again
   * from the new field, as one mounted then is - in the same render, so the values it held before are
   * never shown beside the parent form's reset ones.
   */
  const [startedParentFieldMeta, setStartedParentFieldMeta] = useState(parentFieldMeta);

  if (parentFieldMeta !== startedParentFieldMeta) {
    setStartedParentFieldMeta(parentFieldMeta);

    initialFormFieldsStateResolverRef.current = initialFormFieldsStateResolver;
    // The defaults hold the values of the previous start by now
    restoreFormDefaults();
    restartForm();
  }

  const isFollowingHistory = storage === 'qs' && readDefaultsFromStorage;

  /**
   * Whether the history entry Back or Forward landed on holds values the form has not - read again
   * from its query string over the defaults the form was given, as on creating the form.
   */
  const checkIsFormBehindHistoryEntry = () => {
    restoreFormDefaults();

    const serializeFormFields = (formFields: HoneyFormFields<Form, FormContext>) =>
      createHoneyFormSearchParams(
        fields,
        formName,
        getFormSubmitValues(parentField, formContextRef.current, formFields),
      ).toString();

    return (
      serializeFormFields(getInitialFormFieldsState()) !==
      serializeFormFields(formFieldsRef.current)
    );
  };

  /**
   * The history move (`readHistoryMoveCount()`) the form's values were last checked against the
   * entry's for. They are restored to the entry's in the first render after Back or Forward, rather
   * than in a listener of the form's own: a router's listener runs first and renders the app at
   * once (React 19 renders a transition started in `popstate` synchronously), which would show the
   * entry's other state - a list's page - beside the form's values of the entry being left. Not a
   * change made in the form, so `onChange` is not called and nothing is written back.
   */
  const [checkedHistoryMoveCount, setCheckedHistoryMoveCount] = useState(readHistoryMoveCount);
  const renderedHistoryMoveCountRef = useRef(checkedHistoryMoveCount);

  if (isFollowingHistory && checkedHistoryMoveCount !== readHistoryMoveCount()) {
    setCheckedHistoryMoveCount(readHistoryMoveCount());

    if (checkIsFormBehindHistoryEntry()) {
      resetForm();
    }
  }

  useLayoutEffect(() => {
    renderedHistoryMoveCountRef.current = checkedHistoryMoveCount;
  });

  /**
   * Renders the form for Back and Forward where nothing else has since and its values are not the
   * entry's - an entry holding the values the form has already, a list's next page beside its
   * filters, leaves it without a render.
   */
  useEffect(() => {
    if (!isFollowingHistory) {
      return;
    }

    const renderForHistoryMove = () => {
      if (
        renderedHistoryMoveCountRef.current !== readHistoryMoveCount() &&
        checkIsFormBehindHistoryEntry()
      ) {
        rerenderForm();
      }
    };

    window.addEventListener('popstate', renderForHistoryMove);

    return () => {
      window.removeEventListener('popstate', renderForHistoryMove);
    };
  }, []);

  // Detect changes in `externalValues` and update the form values accordingly
  useEffect(() => {
    if (externalValues) {
      setFormValues(externalValues, {
        validate: validateExternalValues,
        updateDirtyValues: !skipSyncDirtyFields,
        dirty: false,
        skipOnChange: true,
        skipResetDependentFields: true,
      });
    }
  }, [externalValues, validateExternalValues, skipSyncDirtyFields]);

  const checkIsAnyFormFieldValidating = () =>
    Object.values(formFieldsRef.current).some(
      (field: HoneyFormField<Form, keyof Form>) => field.isValidating,
    );

  // The fields are read from the ref. The functions a child form's fields are created with on each
  // restart belong to the render it happens in, so any of them seeing `formFields` would keep those
  // of every restart before it in memory
  const formValues = useMemo(() => getFormValues(formFieldsRef.current), [formFields]);
  formValuesRef.current = formValues;

  const formSubmitValues = useMemo(
    () => getFormSubmitValues(parentField, formContext, formFieldsRef.current),
    [formContext, formFields],
  );
  formSubmitValuesRef.current = formSubmitValues;

  const formErrors = useMemo(() => getFormErrors(formFieldsRef.current), [formFields]);
  formErrorsRef.current = formErrors;

  return {
    formId,
    formContext,
    formFieldsRef,
    // Getters are needed to get the form fields, values and etc. using multi forms
    get formDefaultValues() {
      return Object.keys(formDefaultsRef.current).reduce(
        (formDefaults, fieldName) => ({
          ...formDefaults,
          [fieldName]: invokeIfFunction(formDefaultsRef.current[fieldName]),
        }),
        {} as Partial<Form>,
      );
    },
    get formFields() {
      return formFieldsRef.current;
    },
    get formValues() {
      return formValuesRef.current;
    },
    get formSubmitValues() {
      return formSubmitValuesRef.current;
    },
    get formErrors() {
      return formErrorsRef.current;
    },
    get totalFormSubmissions() {
      return totalFormSubmissionsRef.current;
    },
    get isFormDirty() {
      return checkIsFormDirty();
    },
    get isFormValidating() {
      return formState.isValidating;
    },
    get isFormValid() {
      return isFormValidRef.current;
    },
    get isFormSubmitting() {
      return formState.isSubmitting;
    },
    get isFormSubmitted() {
      return isFormSubmittedRef.current;
    },
    get isFormErred() {
      return Object.keys(formErrorsRef.current).length > 0;
    },
    get isFormSubmitAllowed() {
      const isAnyFieldValidating = checkIsAnyFormFieldValidating();

      return (
        !isFormDefaultsFetching &&
        !isFormDefaultsFetchingErred &&
        !isAnyFieldValidating &&
        !formState.isValidating &&
        !formState.isSubmitting
      );
    },
    get isAnyFormFieldValidating() {
      return checkIsAnyFormFieldValidating();
    },
    isFormDefaultsFetching,
    isFormDefaultsFetchingErred,
    hasUnsubmittedForm,
    // Functions
    setFormValues,
    setFormErrors,
    addFormField,
    removeFormField,
    addFormFieldErrors,
    addFormFieldError,
    clearFormErrors,
    validateForm: outerValidateForm,
    submitForm,
    resetForm,
    restoreUnsubmittedForm,
  };
};
