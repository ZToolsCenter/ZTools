import translationManager from '../../../core/translationManager.js'
import providerManager from '../../../core/provider/providerManager.js'
import aiModelsAPI from '../../renderer/aiModels.js'
import { analyzeImage } from '../../shared/imageAnalysis'
import type { InternalRegistrarContext } from './types'

/**
 * 注册AI 模型、翻译和 OCR 供应商相关的内部 API。
 * @param context 共享鉴权注册入口和宿主运行时状态。
 * @returns 无返回值。
 * @throws Electron 拒绝注册重复的通道时抛出异常。
 */
export function registerAiAndProviders(context: InternalRegistrarContext): void {
  // 所有异步通道共用门面的鉴权和注册表。
  const { handleProtectedInternal } = context

  // ==================== AI 供应商管理 API ====================
  handleProtectedInternal('internal:ai-providers-get-all', async (_event) => {
    try {
      const providers = aiModelsAPI.getAllProviders()
      return { success: true, data: providers }
    } catch (error: unknown) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  })

  handleProtectedInternal('internal:ai-providers-get-official', async (_event) => {
    try {
      return { success: true, data: await aiModelsAPI.getOfficialProvider() }
    } catch (error: unknown) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '获取官方模型失败'
      }
    }
  })

  handleProtectedInternal('internal:ai-providers-add', async (_event, provider: any) => {
    return aiModelsAPI.addProvider(provider)
  })

  handleProtectedInternal(
    'internal:ai-providers-update',
    async (_event, provider: any): Promise<any> => {
      return aiModelsAPI.updateProvider(provider)
    }
  )

  handleProtectedInternal('internal:ai-providers-delete', async (_event, providerId: string) => {
    return aiModelsAPI.deleteProvider(providerId)
  })

  handleProtectedInternal(
    'internal:ai-providers-set-enabled',
    async (_event, providerId: string, enabled: boolean) => {
      return aiModelsAPI.setProviderEnabled(providerId, enabled)
    }
  )

  handleProtectedInternal(
    'internal:ai-providers-fetch-models',
    async (_event, apiUrl: string, apiKey: string) => {
      try {
        const data = await aiModelsAPI.fetchModels(apiUrl, apiKey)
        return { success: true, data }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '获取模型列表失败'
        }
      }
    }
  )

  // ==================== Provider（翻译 / OCR 等）管理 API ====================
  handleProtectedInternal('internal:providers-get-all', async (_event, type?: string) => {
    try {
      const data = providerManager.getAllProviders(type as never)
      return { success: true, data }
    } catch (error: unknown) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  })

  handleProtectedInternal('internal:providers-get-settings', async (_event) => {
    try {
      return { success: true, data: providerManager.getSettings() }
    } catch (error: unknown) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  })

  handleProtectedInternal(
    'internal:providers-set-enabled',
    async (_event, providerId: string, enabled: boolean) => {
      try {
        const data = providerManager.setEnabled(providerId, enabled)
        return { success: true, data }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    }
  )

  handleProtectedInternal(
    'internal:providers-set-default',
    async (_event, type: string, providerId: string) => {
      try {
        const data = providerManager.setDefault(type as never, providerId)
        return { success: true, data }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    }
  )

  handleProtectedInternal('internal:providers-get-params', async (_event, providerId: string) => {
    try {
      return { success: true, data: providerManager.getParams(providerId) }
    } catch (error: unknown) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  })

  handleProtectedInternal(
    'internal:providers-set-params',
    async (_event, providerId: string, params: Record<string, unknown>) => {
      try {
        const data = providerManager.setParams(providerId, params)
        return { success: true, data }
      } catch (error: unknown) {
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    }
  )

  // 超级面板翻译状态（供翻译 tab 展示内置 Bergamot 引擎状态）
  handleProtectedInternal('internal:providers-translation-status', async (_event) => {
    return translationManager.getStatus()
  })

  handleProtectedInternal(
    'internal:providers-translation-set-enabled',
    async (_event, enabled: boolean) => {
      translationManager.updateEnabled(enabled)
      return { success: true }
    }
  )

  // ==================== 图片分析 API ====================
  handleProtectedInternal('internal:analyze-image', async (_event, imagePath: string) => {
    return await analyzeImage(imagePath)
  })
}
