import { parentPort, workerData } from 'node:worker_threads'
import AdmZip from 'adm-zip'

// 工作线程只读取归档并写入本次安装的暂存目录，发布由主进程负责。
const { archivePath, stagingPath } = workerData
new AdmZip(archivePath).extractAllTo(stagingPath, true)
parentPort.postMessage('extracted')
