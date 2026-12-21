import { act, renderHook, waitFor } from '@testing-library/react';

import type { HoneyFormOptions } from '../types';
import { useHoneyForm } from '../hooks';
import { defer } from '../tests.helpers';

describe('Form dirty state', () => {
  type NameForm = {
    name: string;
  };

  const renderNameForm = (onSubmit?: HoneyFormOptions<NameForm>['onSubmit']) =>
    renderHook(() =>
      useHoneyForm<NameForm>({
        fields: {
          name: {
            type: 'string',
            defaultValue: 'Apple',
          },
        },
        onSubmit,
      }),
    );

  it('should not be dirty once a text field is back to its initial value', () => {
    const { result } = renderNameForm();

    act(() => result.current.formFields.name.setValue('Apples'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.name.setValue('Apple'));
    expect(result.current.isFormDirty).toBe(false);
  });

  it.each([undefined, null, ''])(
    'should not be dirty once a letter typed into a text field starting from %o is deleted',
    defaultValue => {
      const { result } = renderHook(() =>
        useHoneyForm<NameForm>({
          fields: {
            name: {
              type: 'string',
              defaultValue,
            },
          },
        }),
      );

      act(() => result.current.formFields.name.setValue('A'));
      expect(result.current.isFormDirty).toBe(true);

      act(() => result.current.formFields.name.setValue(''));
      expect(result.current.isFormDirty).toBe(false);
    },
  );

  it('should not be dirty once a number field is typed back to its initial number', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ price: number }>({
        fields: {
          price: {
            type: 'number',
            defaultValue: 1500,
          },
        },
      }),
    );

    act(() => result.current.formFields.price.setValue('15' as never));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.price.setValue('1,500' as never));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should not be dirty once a choice is switched there and back', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ carrier: string; express: boolean }>({
        fields: {
          carrier: {
            type: 'radio',
            defaultValue: 'dhl',
          },
          express: {
            type: 'checkbox',
          },
        },
      }),
    );

    act(() => result.current.formFields.carrier.setValue('evri'));
    act(() => result.current.formFields.express.setValue(true));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.carrier.setValue('dhl'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.express.setValue(false));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should be dirty when "none" is picked in a choice nothing was picked in', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ materialId: string | null }>({
        fields: {
          materialId: {
            type: 'string',
          },
        },
      }),
    );

    act(() => result.current.formFields.materialId.setValue(null));
    expect(result.current.isFormDirty).toBe(true);
  });

  it('should stay dirty while a list holds another array, whatever is in it', () => {
    const initialTags = ['red'];

    const { result } = renderHook(() =>
      useHoneyForm<{ tags: string[] }>({
        fields: {
          tags: {
            type: 'object',
            defaultValue: initialTags,
          },
        },
      }),
    );

    act(() => result.current.formFields.tags.setValue(['red']));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.tags.setValue(initialTags));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should stay dirty while any other field differs from its initial value', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ name: string; age: number }>({
        fields: {
          name: {
            type: 'string',
            defaultValue: 'Apple',
          },
          age: {
            type: 'number',
            defaultValue: 1,
          },
        },
      }),
    );

    act(() => result.current.setFormValues({ name: 'Pear', age: 2 }));
    act(() => result.current.formFields.name.setValue('Apple'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.setFormValues({ age: 1 }));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should stay dirty when a choice switched back has reset a field that depends on it', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ material: string; color: string }>({
        fields: {
          material: {
            type: 'string',
            defaultValue: 'pla',
          },
          color: {
            type: 'string',
            defaultValue: 'red',
            dependsOn: 'material',
          },
        },
      }),
    );

    act(() => result.current.formFields.material.setValue('petg'));
    act(() => result.current.formFields.material.setValue('pla'));
    expect(result.current.formFields.color.displayValue).toBeUndefined();
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.color.setValue('red'));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should compare with the submitted values once the form is submitted', async () => {
    const { result } = renderNameForm(() => Promise.resolve());

    act(() => result.current.formFields.name.setValue('Pear'));
    await act(() => result.current.submitForm());
    expect(result.current.isFormDirty).toBe(false);
    expect(result.current.formFields.name.isDirty).toBe(false);

    act(() => result.current.formFields.name.setValue('Apple'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.name.setValue('Pear'));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should be clean once submitted when the submit handler sets a field itself', async () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ message: string }>({
        fields: {
          message: {
            type: 'string',
            defaultValue: 'Draft',
          },
        },
      }),
    );

    act(() => result.current.formFields.message.setValue('Hello'));

    await act(() =>
      result.current.submitForm(() => {
        result.current.formFields.message.setValue('');

        return Promise.resolve();
      }),
    );

    expect(result.current.isFormDirty).toBe(false);
  });

  it('should keep comparing with the initial values when the submission is refused', async () => {
    const { result } = renderNameForm(() => Promise.resolve({ name: ['Taken'] }));

    act(() => result.current.formFields.name.setValue('Pear'));
    await act(() => result.current.submitForm());
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.name.setValue('Apple'));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should compare with a value set without marking the form dirty', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ carrier: string }>({
        fields: {
          carrier: {
            type: 'radio',
            defaultValue: 'dhl',
          },
        },
      }),
    );

    act(() => result.current.formFields.carrier.setValue('evri', { dirty: false }));
    expect(result.current.isFormDirty).toBe(false);

    act(() => result.current.formFields.carrier.setValue('dhl'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.formFields.carrier.setValue('evri'));
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should stay dirty when a changed field is set without marking the form dirty', () => {
    const { result } = renderNameForm();

    act(() => result.current.formFields.name.setValue('pear'));
    act(() => result.current.formFields.name.setValue('Pear', { dirty: false }));
    expect(result.current.isFormDirty).toBe(true);
  });

  it('should synchronize a submitted field with external values that skip dirty fields', async () => {
    const { result, rerender } = renderHook(
      ({ values }) =>
        useHoneyForm<NameForm>({
          fields: {
            name: {
              type: 'string',
            },
          },
          values,
          skipSyncDirtyFields: true,
          onSubmit: () => Promise.resolve(),
        }),
      {
        initialProps: {
          values: {
            name: 'Apple',
          },
        },
      },
    );

    act(() => result.current.formFields.name.setValue('Pear'));

    rerender({ values: { name: 'Orange' } });
    expect(result.current.formFields.name.displayValue).toBe('Pear');

    await act(() => result.current.submitForm());

    rerender({ values: { name: 'Banana' } });
    expect(result.current.formFields.name.displayValue).toBe('Banana');
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should set a clean field the same values reset, when only the dirty ones are left alone', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ material: string; color: string }>({
        fields: {
          material: {
            type: 'string',
            defaultValue: 'pla',
          },
          color: {
            type: 'string',
            defaultValue: 'red',
            dependsOn: 'material',
          },
        },
      }),
    );

    act(() =>
      result.current.setFormValues(
        { material: 'petg', color: 'blue' },
        { updateDirtyValues: false },
      ),
    );
    expect(result.current.formValues).toStrictEqual({ material: 'petg', color: 'blue' });
  });

  it('should render the form once when a submission leaves it clean', async () => {
    let totalRenders = 0;
    let totalSubmittedRenders = 0;

    const { result } = renderHook(() => {
      totalRenders += 1;

      return useHoneyForm<NameForm>({
        fields: {
          name: {
            type: 'string',
          },
        },
        // Lets the renders of the validation happen first
        onSubmit: () =>
          defer(() => {
            totalSubmittedRenders = totalRenders;
          }),
      });
    });

    act(() => result.current.formFields.name.setValue('Apple'));
    await act(() => result.current.submitForm());

    expect(result.current.isFormDirty).toBe(false);
    expect(totalRenders).toBe(totalSubmittedRenders + 1);
  });

  it('should compare with the defaults once they are fetched', async () => {
    const { result } = renderHook(() =>
      useHoneyForm<NameForm>({
        fields: {
          name: {
            type: 'string',
          },
        },
        defaults: () => Promise.resolve({ name: 'Apple' }),
      }),
    );

    await waitFor(() => expect(result.current.formFields.name.displayValue).toBe('Apple'));
    expect(result.current.isFormDirty).toBe(false);

    act(() => result.current.formFields.name.setValue('Apples'));
    act(() => result.current.formFields.name.setValue('Apple'));
    expect(result.current.isFormDirty).toBe(false);

    act(() => result.current.formFields.name.setValue(''));
    expect(result.current.isFormDirty).toBe(true);
  });

  it('should not be dirty once its only changed field is reset', () => {
    const { result } = renderNameForm();

    act(() => result.current.formFields.name.setValue('Pear'));
    act(() => result.current.formFields.name.resetValue());
    expect(result.current.isFormDirty).toBe(false);
  });

  it('should stay dirty when a changed field is removed from the form', () => {
    const { result } = renderHook(() =>
      useHoneyForm<{ name: string; nickname?: string }>({
        fields: {
          name: {
            type: 'string',
          },
          nickname: {
            type: 'string',
          },
        },
      }),
    );

    act(() => result.current.formFields.nickname.setValue('Pear'));
    act(() => result.current.removeFormField('nickname'));
    expect(result.current.isFormDirty).toBe(true);

    act(() => result.current.resetForm());
    expect(result.current.isFormDirty).toBe(false);
  });
});
