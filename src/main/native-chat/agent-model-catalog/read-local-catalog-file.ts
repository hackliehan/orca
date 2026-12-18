import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'

export async function readLocalCatalogFile(path: string, limit: number) {
  const { handle, stats: info } = await openLocalRegularFile(path)
  try {
    if (!info.isFile() || !info.size || info.size > limit) {
      return
    }
    const buffer = await readLocalFileBounded(handle, limit, info.size)
    if (buffer.length === info.size) {
      return { text: buffer.toString('utf8'), at: info.mtimeMs }
    }
    return undefined
  } finally {
    await handle.close()
  }
}
