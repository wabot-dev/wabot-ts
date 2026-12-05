import { singleton } from '@/core/injection'

import { DescriptionMetadataStore } from '@/core/description'
import { IConstructor } from '@/core/generics'
import { ValidationMetadataStore } from '@/core/validation'
import { IToolMetadata } from './IToolMetadata'
import { IToolOptions } from './IToolOptions'

/**
 * Registry of `@tools` classes (also fed by the deprecated `@mindsetModule`).
 * Turns a tool class into the per-function schema/dispatch info that both
 * {@link MindsetOperator} and the agent runtime consume through
 * {@link ToolInvoker}.
 */
@singleton()
export class ToolMetadataStore {
  private readonly toolClasses = new Map<Function, IToolMetadata>()
  private readonly toolOptions = new Map<Function, Map<string, IToolOptions>>()

  constructor(
    private descriptionMetadataStore: DescriptionMetadataStore,
    private validationMetadataStore: ValidationMetadataStore,
  ) {}

  public saveToolMetadata(metadata: IToolMetadata): void {
    this.toolClasses.set(metadata.constructor, metadata)
  }

  public saveToolOptions(toolCtor: Function, functionName: string, options: IToolOptions): void {
    let classOptions = this.toolOptions.get(toolCtor)
    if (!classOptions) {
      this.toolOptions.set(toolCtor, (classOptions = new Map()))
    }
    classOptions.set(functionName, { ...classOptions.get(functionName), ...options })
  }

  /** What `@toolOptions` declared for one tool function, if anything. */
  public getToolOptions(toolCtor: Function, functionName: string): IToolOptions | undefined {
    return this.toolOptions.get(toolCtor)?.get(functionName)
  }

  /** The model a tool declared with `@toolOptions({ returns })`, with its validators. */
  private returnsInfo(options: IToolOptions | undefined) {
    if (!options?.returns) return undefined
    const isArray = Array.isArray(options.returns)
    const model = (
      isArray ? (options.returns as IConstructor<any>[])[0] : options.returns
    ) as IConstructor<any>
    if (typeof model !== 'function') {
      throw new Error(`@toolOptions returns must be a model class or [ModelClass]`)
    }
    return {
      model,
      isArray,
      validatorsInfo: this.validationMetadataStore.getModelValidatorsInfo(model),
    }
  }

  public getToolClassInfo(toolCtor: IConstructor<any>) {
    const tool = this.toolClasses.get(toolCtor)
    if (!tool) {
      throw new Error(`not found @tools info for ${toolCtor.name}`)
    }

    const descriptions = this.descriptionMetadataStore.getModelDescriptions(toolCtor)
    const functions = descriptions.filter((x) => x.propertyType === Function)

    return {
      config: tool.config,
      functions: functions.map((x) => {
        if (x.functionArgsTypes && x.functionArgsTypes.length > 1) {
          throw new Error(
            `invalid tool function ${x.propertyName}, should have none or one object parámeter`,
          )
        }

        const functionArgsModel =
          x.functionArgsTypes && x.functionArgsTypes.length === 1 ? x.functionArgsTypes[0] : null

        const argsDescriptions =
          (functionArgsModel &&
            this.descriptionMetadataStore.getModelDescriptions(functionArgsModel as any)) ??
          []

        const functionArgsModelValidatorsInfo =
          functionArgsModel &&
          this.validationMetadataStore.getModelValidatorsInfo(functionArgsModel as any)

        const argsValidators = functionArgsModelValidatorsInfo?.properties ?? {}

        const where = `${toolCtor.name}.${x.propertyName}(${functionArgsModel?.name ?? ''})`
        const argsDescriptionsWithTypes = argsDescriptions.map((argDescription) => {
          const argValidator = argsValidators[argDescription.propertyName]
          const typeValidator = argValidator?.validators?.find((x) => x.typeDescriptor)
          const typeDescriptor = typeValidator?.typeDescriptor

          if (!typeDescriptor) {
            throw new Error(
              `${where}: the property '${argDescription.propertyName}' needs a type validator ` +
                '(@isString, @isNumber, @isBoolean, @isDate, @isIn, @isModel, @isArray…)',
            )
          }

          return { ...argDescription, typeDescriptor }
        })

        const described = new Set(argsDescriptions.map((d) => d.propertyName))
        const undescribed = Object.keys(argsValidators).filter((name) => !described.has(name))
        if (undescribed.length > 0) {
          throw new Error(
            `${where}: ${undescribed.map((name) => `'${name}'`).join(', ')} ` +
              `${undescribed.length > 1 ? 'have' : 'has'} validators but no @description: ` +
              'the model reads it to know what to pass',
          )
        }

        return {
          moduleConstructor: toolCtor,
          function: x,
          name: x.propertyName,
          description: x.description,
          argsDescriptions: argsDescriptionsWithTypes,
          argsValidatorsInfo: functionArgsModelValidatorsInfo,
          options: this.toolOptions.get(toolCtor)?.get(x.propertyName),
          returns: this.returnsInfo(this.toolOptions.get(toolCtor)?.get(x.propertyName)),
        }
      }),
    }
  }
}

export type IToolClassInfo = ReturnType<ToolMetadataStore['getToolClassInfo']>
export type IToolFunctionInfo = IToolClassInfo['functions'][number]
