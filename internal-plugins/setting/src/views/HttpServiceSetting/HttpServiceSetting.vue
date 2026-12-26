<script setup lang="ts">
import {
  useClipboardCopy,
  ZBadge,
  ZButton,
  ZEmpty,
  ZInput,
  ZJsonViewer,
  ZNumberInput,
  ZPageShell,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch
} from '@ui'
import { Globe } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useToast } from '@/components'

const { success, error, warning, confirm } = useToast()
const { copy } = useClipboardCopy()

const enabled = ref(false)
const port = ref(36578)
const apiKey = ref('')
const showKey = ref(false)
const running = ref(false)

const serviceAddress = computed(() => `http://127.0.0.1:${port.value}`)

const responseExample = { code: 0, message: '操作成功' }

interface ApiEndpoint {
  method: 'GET' | 'POST'
  path: string
  desc: string
  auth: boolean
  body?: unknown
}

const apiEndpoints: ApiEndpoint[] = [
  { method: 'GET', path: '/', desc: '服务状态检测，返回 Hello ZTools（无需认证）', auth: false },
  {
    method: 'POST',
    path: '/api/window/show',
    desc: '显示主窗口，可传 text 参数填充搜索框',
    auth: true,
    body: { text: '设置' }
  },
  { method: 'POST', path: '/api/window/hide', desc: '隐藏主窗口', auth: true },
  {
    method: 'POST',
    path: '/api/window/toggle',
    desc: '切换主窗口显示/隐藏状态',
    auth: true
  },
  {
    method: 'POST',
    path: '/api/plugin/launch',
    desc: '启动插件，支持传参。pluginName 对应 plugin.json 中的 name，code 和 type（text、over 等）也保持和 plugin.json 一致。type=files 时 payload 可传文件路径数组',
    auth: true,
    body: {
      pluginName: '插件名称',
      code: '功能 code',
      type: 'text',
      payload: '传给插件的内容'
    }
  }
]

function buildCurl(item: ApiEndpoint): string {
  const url = `http://127.0.0.1:${port.value}${item.path}`
  if (item.method === 'GET') {
    return `curl ${url}`
  }
  let cmd = `curl -X POST ${url} -H "Authorization: Bearer ${apiKey.value}"`
  if (item.body) {
    cmd += ` -H "Content-Type: application/json" -d '${JSON.stringify(item.body)}'`
  }
  return cmd
}

/**
 * 将文本写入系统剪贴板（支持 Electron 非焦点下的 legacy 降级）并展示结果提示。
 *
 * @param text 待复制的文本内容。
 * @param successMessage 复制成功后的提示文案。
 * @returns 复制流程完成后结束的 Promise。
 */
async function copyWithToast(text: string, successMessage: string): Promise<void> {
  // 仅当 Clipboard API 或 execCommand('copy') 明确返回成功时提示已复制。
  const ok = await copy(text)
  if (ok) {
    success(successMessage)
  } else {
    error('复制失败')
  }
}

/**
 * 复制指定 API 端点对应的 curl 调用命令。
 *
 * @param item API 端点定义。
 * @returns 复制流程完成后结束的 Promise。
 */
async function copyCurl(item: ApiEndpoint): Promise<void> {
  await copyWithToast(buildCurl(item), 'curl 命令已复制')
}

async function loadConfig(): Promise<void> {
  try {
    const result = await window.ztools.internal.httpServerGetConfig()
    if (result.success && result.config) {
      enabled.value = result.config.enabled
      port.value = result.config.port
      apiKey.value = result.config.apiKey
    }
    const statusResult = await window.ztools.internal.httpServerStatus()
    if (statusResult.success) {
      running.value = statusResult.running ?? false
    }
  } catch (err) {
    console.error('加载 HTTP 服务配置失败:', err)
  }
}

/**
 * 保存 HTTP 服务配置，并更新页面上的监听状态。
 * @returns 配置应用成功时返回 true，失败时返回 false。
 */
async function saveConfig(): Promise<boolean> {
  try {
    const result = await window.ztools.internal.httpServerSaveConfig({
      enabled: enabled.value,
      port: port.value,
      apiKey: apiKey.value
    })
    // 监听失败也要更新状态，例如切换到占用端口时旧监听已经停止。
    if (!result.success) {
      error(`保存失败：${result.error}`)
    } else if (result.config) {
      apiKey.value = result.config.apiKey
    }
    const statusResult = await window.ztools.internal.httpServerStatus()
    running.value = statusResult.success ? (statusResult.running ?? false) : false
    return result.success
  } catch (err: unknown) {
    error(`保存失败：${err instanceof Error ? err.message : '未知错误'}`)
    return false
  }
}

/**
 * 应用 HTTP 服务开关设置，确认监听成功后提示用户。
 * @returns 设置处理结束后完成的 Promise。
 */
async function handleToggle(): Promise<void> {
  const saved = await saveConfig()
  if (saved && enabled.value && running.value) {
    success('HTTP 服务已启动')
  }
}

/**
 * 校验并持久化用户提交的 HTTP 服务端口。
 *
 * @param nextPort 提交的新端口号。
 * @returns 端口校验及保存完成后结束的 Promise。
 */
async function handlePortChange(nextPort: number): Promise<void> {
  // 兜底校验范围，避免外部或异常状态写入非法端口。
  if (!Number.isInteger(nextPort) || nextPort < 1024 || nextPort > 65535) {
    warning('端口号需在 1024 ~ 65535 之间')
    port.value = 36578
    return
  }
  port.value = nextPort
  if (enabled.value) {
    await saveConfig()
  }
}

/**
 * 端口输入框被清空或输入无效内容并自动回滚时向用户给出范围提示。
 *
 * @returns 无返回值。
 */
function handleInvalidPort(): void {
  // 保持既有无效输入反馈，提示合法端口区间。
  warning('端口号需在 1024 ~ 65535 之间')
}

/**
 * 复制当前本地 HTTP 服务地址。
 *
 * @returns 复制流程完成后结束的 Promise。
 */
async function copyAddress(): Promise<void> {
  await copyWithToast(serviceAddress.value, '地址已复制')
}

/**
 * 复制当前 HTTP API 访问密钥。
 *
 * @returns 复制流程完成后结束的 Promise。
 */
async function copyKey(): Promise<void> {
  await copyWithToast(apiKey.value, '密钥已复制')
}

async function regenerateKey(): Promise<void> {
  const confirmed = await confirm({
    title: '重新生成密钥',
    message: '重新生成后，使用旧密钥的第三方应用将无法访问。确定要继续吗？',
    type: 'danger',
    confirmText: '确定',
    cancelText: '取消'
  })
  if (!confirmed) return

  try {
    const result = await window.ztools.internal.httpServerRegenerateKey()
    if (result.success && result.apiKey) {
      apiKey.value = result.apiKey
      success('密钥已重新生成')
    } else {
      error(`生成失败：${result.error}`)
    }
  } catch (err: unknown) {
    error(`生成失败：${err instanceof Error ? err.message : '未知错误'}`)
  }
}

onMounted(() => {
  loadConfig()
})
</script>
<template>
  <ZPageShell title="HTTP 服务" description="提供本地 HTTP API 供外部调用">
    <template #actions>
      <div
        class="header-toggle inline-flex min-h-[32px] shrink-0 items-center gap-2.5 rounded-[8px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] py-1 pr-2.5 pl-3 shadow-[var(--z-card-shadow)]"
      >
        <label
          for="http-service-toggle"
          class="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[12.5px] font-medium text-[var(--z-fg)]"
        >
          <span
            class="size-1.5 rounded-full transition-colors duration-150"
            :class="
              enabled && running
                ? 'bg-[var(--z-success)]'
                : enabled
                  ? 'bg-[var(--z-warning)]'
                  : 'bg-[var(--z-fg-muted)]'
            "
          />
          HTTP 服务
        </label>
        <ZSwitch
          id="http-service-toggle"
          v-model="enabled"
          size="sm"
          aria-label="HTTP 服务"
          @change="handleToggle"
        />
      </div>
    </template>

    <template v-if="enabled">
      <ZSettingGroup title="服务配置">
        <ZSettingRow label="服务地址" vertical>
          <template #badge>
            <ZBadge :tone="running ? 'success' : 'neutral'">
              <span
                class="size-1.5 rounded-full"
                :class="running ? 'bg-[var(--z-success)]' : 'bg-[var(--z-fg-muted)]'"
              />
              {{ running ? '运行中' : '未启动' }}
            </ZBadge>
          </template>
          <div class="flex w-full items-center gap-2">
            <ZInput
              :model-value="serviceAddress"
              class="min-w-0 flex-1 font-mono text-[12.5px] tabular-nums"
              readonly
            />
            <ZButton variant="solid" @click="copyAddress">复制</ZButton>
          </div>
        </ZSettingRow>

        <ZSettingRow label="端口号" description="监听本地回环地址端口（1024 ~ 65535）">
          <ZNumberInput
            v-model="port"
            :min="1024"
            :max="65535"
            :step="1"
            integer
            aria-label="端口号"
            class="w-[120px]"
            @change="handlePortChange"
            @invalid="handleInvalidPort"
          />
        </ZSettingRow>

        <ZSettingRow label="API 访问密钥" vertical>
          <div class="flex w-full flex-wrap items-center gap-2">
            <ZInput
              :model-value="showKey ? apiKey : '••••••••••••••••'"
              class="min-w-[180px] flex-1 font-mono text-[12.5px]"
              readonly
            />
            <ZButton @click="showKey = !showKey">
              {{ showKey ? '隐藏' : '显示' }}
            </ZButton>
            <ZButton @click="copyKey">复制</ZButton>
            <ZButton variant="warning" @click="regenerateKey">重新生成</ZButton>
          </div>
        </ZSettingRow>
      </ZSettingGroup>

      <ZSettingGroup
        title="API 文档"
        description="业务接口均为 POST 请求，需在请求头中携带 API 密钥"
      >
        <ZSettingRow label="认证方式" vertical>
          <code
            class="w-full break-all rounded-[6px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] px-3 py-1.5 font-mono text-[12px] text-[var(--z-accent)] select-text"
          >
            Authorization: Bearer &lt;API_KEY&gt;
          </code>
        </ZSettingRow>

        <div v-for="item in apiEndpoints" :key="item.path" class="px-4 py-3">
          <div class="flex items-center gap-2.5">
            <ZBadge
              :tone="item.method === 'GET' ? 'success' : 'accent'"
              size="xs"
              shape="tag"
              class="shrink-0 font-mono font-bold tracking-[0.04em]"
            >
              {{ item.method }}
            </ZBadge>
            <code
              class="min-w-0 flex-1 truncate font-mono text-[12.5px] font-medium text-[var(--z-fg)] select-text"
            >
              {{ item.path }}
            </code>
            <ZButton size="sm" class="shrink-0" @click="copyCurl(item)">复制 curl</ZButton>
          </div>
          <p class="mt-1.5 mb-0 text-[12.5px] leading-relaxed text-[var(--z-fg-secondary)]">
            {{ item.desc }}
          </p>
          <ZJsonViewer v-if="item.body" :data="item.body" :deep="3" compact class="mt-2.5" />
        </div>

        <ZSettingRow label="统一返回格式" vertical>
          <ZJsonViewer :data="responseExample" :deep="3" compact class="w-full" />
        </ZSettingRow>
      </ZSettingGroup>
    </template>

    <ZEmpty
      v-else
      framed
      :icon="Globe"
      title="HTTP 服务未开启"
      description="开启右上角「HTTP 服务」开关后，外部应用可通过本地 HTTP 接口调用功能"
      class="min-h-[300px] flex-1"
    />
  </ZPageShell>
</template>
