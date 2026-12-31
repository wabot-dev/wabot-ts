import { IConstructor } from '@/core/generics'
import { container } from '@/core/injection'
import type { Secret } from '@/core/secrets/Secret'
import { ValidationMetadataStore } from './metadata/ValidationMetadataStore'
import { IModelValidationResult } from './core/contracts'
import { validateModel } from './core/validateModel'

/**
 * What the validators accept for a model `T`: its own shape, except that a
 * `Date` may also come as epoch ms or an ISO string (`@isDate` turns both into
 * a `Date`) — so a stored entity, whose dates are ms, maps straight to a DTO —
 * and a `Secret` as text (`@isSecret`).
 */
export type IValidateInputShape<T> = T extends Date
  ? Date | number | string
  : T extends Secret
    ? Secret | string
    : T extends Array<infer U>
      ? Array<IValidateInputShape<U>>
      : T extends object
        ? {
            [K in keyof T]: IValidateInputShape<T[K]>
          }
        : T

export function validateAndTransform<V>(
  value: IValidateInputShape<V>,
  modelConstructor: IConstructor<V>,
): IModelValidationResult<V> {
  const metadataStore = container.resolve(ValidationMetadataStore)
  const info = metadataStore.getModelValidatorsInfo(modelConstructor)
  return validateModel(value, info)
}
