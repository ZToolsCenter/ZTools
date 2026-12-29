import { parentPort, workerData } from 'node:worker_threads'
import { unpackFFmpegPackage, type FFmpegPackage } from './ffmpegPackage'

export interface FFmpegWorkerInput {
  archive: FFmpegPackage
  archivePath: string
  stagingDir: string
}

// 只传递文件路径和镜像配置；任务完成后自然退出，释放整个 WASM 实例。
const { archive, archivePath, stagingDir }: FFmpegWorkerInput = workerData
void unpackFFmpegPackage(archive, archivePath, stagingDir).then(
  (executable) => parentPort!.postMessage(executable),
  (error) => parentPort!.postMessage(error)
)
