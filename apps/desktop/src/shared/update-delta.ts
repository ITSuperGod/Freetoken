/** 文件级热更新（差异更新）清单格式，由打包脚本生成、主进程校验与消费。 */

export const UPDATE_DELTA_FORMAT = 1;

/** 每个版本的差异清单与文件包都使用带版本号的文件名，避免覆盖历史 Release 资源。 */
export function deltaAssetNames(version: string): { manifest: string; bundle: string } {
  const safe = version.replace(/[^0-9A-Za-z._-]+/g, '-');
  return {
    manifest: `Ftoken-app-${safe}.json`,
    bundle: `Ftoken-app-${safe}.bin.gz`,
  };
}

export interface UpdateDeltaBundleInfo {
  name: string;
  /** 完整差异文件包大小（字节） */
  size: number;
  /** 完整差异文件包 SHA-256（小写十六进制） */
  sha256: string;
}

export interface UpdateDeltaFile {
  /** 相对于 resources/app 的 POSIX 路径 */
  path: string;
  /** 解压后的文件大小（字节） */
  size: number;
  /** 解压后的文件 SHA-256（小写十六进制） */
  sha256: string;
  /** 该文件压缩块在完整差异包中的起始偏移 */
  offset: number;
  /** 该文件压缩块长度（gzip 独立成员） */
  length: number;
  encoding: 'gzip';
}

export interface UpdateDeltaManifest {
  format: number;
  version: string;
  createdAt: string;
  bundle: UpdateDeltaBundleInfo;
  files: UpdateDeltaFile[];
}
