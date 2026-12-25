<script setup lang="ts">
import { ZInput, ZSelect, ZSettingGroup, ZSettingRow, ZSwitch } from '@ui'
import { ref } from 'vue'
import { useToast } from '@/components'
import { useGeneralSettingsContext } from '../useGeneralSettings'

const { error, info } = useToast()
const { platform, proxyEnabled, proxyUrl, devToolsMode, disableGpuAcceleration, saveSettings } =
  useGeneralSettingsContext()

const savingGpuAcceleration = ref(false)

const devToolsModeOptions = [
  { label: '独立窗口', value: 'detach' },
  { label: '靠右', value: 'right' },
  { label: '靠下', value: 'bottom' },
  { label: '独立窗口（可停靠）', value: 'undocked' }
]

/**
 * 校验代理地址是否符合支持的协议格式（http / https / socks5 / socks4）。
 *
 * @param url 待校验的代理 URL 字符串。
 * @returns 格式合法时返回 true，否则返回 false。
 */
function isValidProxyUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return ['http:', 'https:', 'socks5:', 'socks4:'].includes(parsed.protocol)
  } catch {
    return false
  }
}

/**
 * 保存并同步网络代理开关状态，失败时回滚界面开关。
 *
 * @returns 代理配置更新或回滚完成后结束的 Promise。
 */
async function handleProxyEnabledChange(): Promise<void> {
  try {
    await saveSettings()
    await window.ztools.internal.setProxyConfig({
      enabled: proxyEnabled.value,
      url: proxyUrl.value
    })
    console.log('代理开关已更新:', proxyEnabled.value)
    info(proxyEnabled.value ? '代理已启用' : '代理已禁用')
  } catch (err) {
    console.error('更新代理开关失败:', err)
    // 失败时恢复开关原状态，避免与主进程代理状态脱节。
    proxyEnabled.value = !proxyEnabled.value
  }
}

/**
 * 校验并保存代理服务器地址，然后通知主进程刷新代理配置。
 *
 * @returns 代理地址校验、保存与同步完成后结束的 Promise。
 */
async function handleProxyUrlChange(): Promise<void> {
  try {
    // 非空地址需通过协议与 URL 语法校验后再写入配置。
    if (proxyUrl.value && !isValidProxyUrl(proxyUrl.value)) {
      error('代理地址格式不正确，请使用 http://host:port 或 socks5://host:port 格式')
      return
    }

    await saveSettings()
    await window.ztools.internal.setProxyConfig({
      enabled: proxyEnabled.value,
      url: proxyUrl.value
    })
    console.log('代理地址已更新:', proxyUrl.value)
    info('代理地址已更新')
  } catch (err: any) {
    console.error('更新代理地址失败:', err)
    error(`更新代理地址失败: ${err?.message || '未知错误'}`)
  }
}

/**
 * 保存插件开发者工具默认停靠位置。
 *
 * @returns 设置保存完成后结束的 Promise。
 */
async function handleDevToolsModeChange(): Promise<void> {
  try {
    await saveSettings()
    console.log('开发者工具位置已更新:', devToolsMode.value)
  } catch (err) {
    console.error('保存开发者工具位置失败:', err)
  }
}

/**
 * 单独保存 GPU 启动策略，确认成功后提示重启；写入失败时回滚开关。
 *
 * @returns 设置写入或界面状态恢复后结束的 Promise。
 */
async function handleDisableGpuAccelerationChange(): Promise<void> {
  const disabled = disableGpuAcceleration.value
  savingGpuAcceleration.value = true
  try {
    // 合并设备设置，只更新 GPU 字段，保留其他页面写入的配置。
    const result = await window.ztools.internal.patchGeneralSettings({
      disableGpuAcceleration: disabled
    })
    if (!result?.ok) throw new Error(result?.message || 'GPU 设置写入失败')
    info('设置已保存，重启应用后生效')
  } catch (err) {
    disableGpuAcceleration.value = !disabled
    console.error('保存 GPU 加速设置失败:', err)
    error('保存 GPU 加速设置失败')
  } finally {
    savingGpuAcceleration.value = false
  }
}
</script>

<template>
  <!-- ==================== 网络 ==================== -->
  <ZSettingGroup title="网络">
    <ZSettingRow label="网络代理" description="配置 HTTP/HTTPS 代理服务器">
      <ZSwitch v-model="proxyEnabled" aria-label="网络代理" @change="handleProxyEnabledChange" />
    </ZSettingRow>

    <ZSettingRow
      v-if="proxyEnabled"
      label="代理地址"
      description="格式: http://host:port 或 socks5://host:port"
    >
      <ZInput
        v-model="proxyUrl"
        class="w-[220px]"
        placeholder="例如: http://127.0.0.1:7890"
        @blur="handleProxyUrlChange"
        @keyup.enter="handleProxyUrlChange"
      />
    </ZSettingRow>
  </ZSettingGroup>

  <!-- ==================== 开发者 ==================== -->
  <ZSettingGroup title="开发者">
    <ZSettingRow label="开发者工具位置" description="设置插件开发者工具的默认打开位置">
      <ZSelect
        v-model="devToolsMode"
        class="w-[180px]"
        :options="devToolsModeOptions"
        @change="handleDevToolsModeChange"
      />
    </ZSettingRow>

    <div class="flex min-h-[46px] items-center justify-between gap-3.5 px-3.5 py-2.5">
      <div class="min-w-0 flex-1">
        <span
          id="gpu-acceleration-label"
          class="block text-[13px] font-medium leading-snug text-[var(--z-fg)]"
        >
          {{ platform === 'win32' ? '完全禁用 GPU 加速' : '关闭 GPU 加速' }}
        </span>
        <p
          v-if="platform === 'win32'"
          class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]"
        >
          默认仅关闭 GPU 图层合成，保留 3D
          等硬件加速。遇到渲染兼容性问题时可开启此项，修改后需重启。
        </p>
        <p v-else class="m-0 mt-0.5 text-[11.5px] leading-[1.4] text-[var(--z-fg-secondary)]">
          禁用硬件加速渲染，可解决白屏、渲染异常等 GPU 兼容性问题，修改后需重启应用生效
        </p>
      </div>
      <ZSwitch
        v-model="disableGpuAcceleration"
        aria-labelledby="gpu-acceleration-label"
        class="shrink-0"
        :disabled="savingGpuAcceleration"
        @change="handleDisableGpuAccelerationChange"
      />
    </div>
  </ZSettingGroup>
</template>
