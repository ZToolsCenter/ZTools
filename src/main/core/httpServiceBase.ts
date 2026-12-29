import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  httpServiceConfigSchema,
  storedHttpServiceConfigSchema,
  type HttpServiceConfig
} from '../../shared/schemas/httpMcp'
import databaseAPI from '../api/shared/database'
import { listenHttpServer } from './listenHttpServer'

const MAX_BODY_SIZE = 1024 * 1024
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
}

/**
 * 读取并解析有大小上限的请求体，空请求按空对象处理。
 * @param req 当前入站请求。
 * @returns 解析后的 JSON 值，由具体服务检查其结构。
 * @throws 超限、中断、读取或解析失败时拒绝。
 */
export function readHttpJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0

    /**
     * 请求结束后释放缓冲区和本次读取的监听。
     * @returns 无返回值。
     */
    const cleanup = (): void => {
      req.off('data', onData).off('end', onEnd).off('error', onError).off('close', onClose)
      chunks.length = 0
    }

    /**
     * 停止读取失败的请求。
     * @param error 读取失败的原因。
     * @returns 无返回值。
     */
    const onError = (error: Error): void => {
      cleanup()
      reject(error)
    }

    /**
     * 处理正文尚未读完就关闭连接的情况。
     * @returns 无返回值。
     */
    const onClose = (): void => onError(new Error('请求已中断'))

    /**
     * 缓存正文分块，超出上限时关闭连接。
     * @param chunk 新收到的原始正文分块。
     * @returns 无返回值。
     */
    const onData = (chunk: Buffer): void => {
      size += chunk.length
      if (size > MAX_BODY_SIZE) {
        // 停止接收后续数据，避免超限请求继续占用内存。
        onError(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    }

    /**
     * 解析完整正文并交给服务校验。
     * @returns 无返回值。
     */
    const onEnd = (): void => {
      const raw = Buffer.concat(chunks).toString('utf8')
      cleanup()
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new SyntaxError('无效的 JSON 格式'))
      }
    }

    req.on('data', onData).once('end', onEnd).once('error', onError).once('close', onClose)
  })
}

/**
 * 发送携带通用 CORS 头的 JSON 或空响应。
 * @param res 当前请求的响应对象。
 * @param statusCode HTTP 状态码。
 * @param body 可选的 JSON 响应正文。
 * @returns 无返回值。
 */
export function sendHttpResponse(res: ServerResponse, statusCode: number, body?: unknown): void {
  // 读取中断或超限时连接可能已经关闭。
  if (res.destroyed || res.writableEnded) return
  const data = body === undefined ? undefined : JSON.stringify(body)
  res.writeHead(
    statusCode,
    data === undefined
      ? CORS_HEADERS
      : { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
  )
  res.end(data)
}

/** 管理 HTTP 服务配置和监听实例，路由与鉴权由各服务负责。 */
export abstract class HttpServiceBase {
  private server: Server | null = null
  protected config: HttpServiceConfig

  /**
   * 建立未启动的服务，保存各服务自己的监听地址与配置位置。
   * @param name 日志中的服务名称。
   * @param host 服务绑定地址。
   * @param dbKey 配置存储键。
   * @param defaultPort 缺少配置时使用的端口。
   * @returns HTTP 服务实例。
   */
  constructor(
    private readonly name: string,
    private readonly host: string,
    private readonly dbKey: string,
    private readonly defaultPort: number
  ) {
    this.config = { enabled: false, port: defaultPort, apiKey: '' }
  }

  /**
   * 加载配置并启动已启用的服务。
   * @returns 初始化完成后结束的 Promise。
   * @throws 端口绑定失败时拒绝。
   */
  public async init(): Promise<void> {
    await this.loadConfig()
    if (this.config.enabled) await this.start()
  }

  /**
   * 读取持久化配置，为旧记录缺失的字段提供默认值。
   * @returns 加载后的配置快照。
   */
  public async loadConfig(): Promise<HttpServiceConfig> {
    try {
      const saved: unknown = databaseAPI.dbGet(this.dbKey)
      if (saved != null) {
        // 持久化值校验失败时禁用服务，避免按损坏的配置启动监听。
        const parsed = storedHttpServiceConfigSchema.safeParse(saved)
        if (!parsed.success) {
          this.config = { enabled: false, port: this.defaultPort, apiKey: '' }
          console.warn(`[${this.name}] 忽略无效配置:`, parsed.error.issues[0]?.path)
        } else {
          this.config = {
            enabled: parsed.data.enabled ?? false,
            port: parsed.data.port ?? this.defaultPort,
            apiKey: parsed.data.apiKey || this.generateApiKey()
          }
        }
      }
    } catch (error) {
      console.error(`[${this.name}] 加载配置失败:`, error)
    }
    return { ...this.config }
  }

  /**
   * 校验并持久化配置修改，写入成功后更新鉴权所用的配置。
   * @param config 本次提交的字段。
   * @returns 已保存的配置快照。
   * @throws 配置无效或保存失败时拒绝。
   */
  public async saveConfig(config: Partial<HttpServiceConfig>): Promise<HttpServiceConfig> {
    const patch = httpServiceConfigSchema.partial().parse(config)
    const next = httpServiceConfigSchema.parse({
      ...this.config,
      apiKey: this.config.apiKey || this.generateApiKey(),
      ...patch
    })
    // LMDB 也会通过返回值报告写入失败，确认落盘后才切换内存配置。
    const result = databaseAPI.dbPut(this.dbKey, next)
    if (result?.error === true || result?.ok === false) {
      throw new Error(result.message || '保存服务配置失败')
    }
    this.config = next
    return { ...next }
  }

  /**
   * 返回当前配置；首次读取时创建并持久化访问密钥。
   * @returns 当前配置快照。
   */
  public getConfig(): HttpServiceConfig {
    if (!this.config.apiKey) {
      // 初次生成的密钥也必须经过持久化才可用于鉴权。
      void this.saveConfig({ apiKey: this.generateApiKey() }).catch((error) => {
        console.error(`[${this.name}] 保存访问密钥失败:`, error)
      })
    }
    return { ...this.config }
  }

  /**
   * 生成服务访问密钥。
   * @returns 十六进制密钥。
   */
  public generateApiKey(): string {
    return randomBytes(16).toString('hex')
  }

  /**
   * 使用当前配置重新启动监听。
   * @returns 服务完成端口绑定后结束的 Promise。
   * @throws 端口绑定失败或启动被取消时拒绝。
   */
  public async start(): Promise<void> {
    // 释放旧监听以便复用端口；较早的启动只能清除自己的实例。
    this.stop()
    const { port } = this.config
    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((error) => {
        console.error(`[${this.name}] 请求处理失败:`, error)
        res.destroy()
      })
    })
    this.server = server

    try {
      await listenHttpServer(server, port, this.host)
      if (this.server !== server) throw new Error('服务启动已取消')
      server.on('error', (error) => {
        console.error(`[${this.name}] 服务器错误:`, error)
        if (this.server === server) this.stop()
      })
      console.log(`[${this.name}] 服务已启动: http://${this.host}:${port}`)
    } catch (error) {
      if (this.server === server) this.server = null
      throw error
    }
  }

  /**
   * 停止监听并释放当前服务引用。
   * @returns 无返回值。
   */
  public stop(): void {
    const server = this.server
    if (!server) return
    this.server = null
    server.close(() => console.log(`[${this.name}] 服务已停止`))
  }

  /**
   * 查询当前服务是否已完成端口绑定。
   * @returns 正在监听时为 true。
   */
  public isRunning(): boolean {
    return this.server?.listening ?? false
  }

  /**
   * 由具体服务处理路由和访问权限。
   * @param req 当前入站请求。
   * @param res 当前请求的响应对象。
   * @returns 请求处理完成后结束的 Promise。
   */
  protected abstract handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void>
}
