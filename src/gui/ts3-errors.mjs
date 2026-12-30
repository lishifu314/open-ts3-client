// TeamSpeak error codes in words the UI can show.
import { ErrorCode, ServerError, floodWaitMs } from "@honeybbq/teamspeak";
import { S3TransferError } from "@honeybbq/teamspeak/file/s3";
import { safeDisplay } from "../ts3-client.mjs";

const TEXT = new Map([
  [ErrorCode.ClientInvalidID, "这个人已经不在线了"],
  [ErrorCode.ClientNicknameInUse, "这个昵称有人在用"],
  [ErrorCode.ClientIsFlooding, "操作太快，服务器让你等一下"],
  [ErrorCode.ChannelInvalidID, "频道不存在"],
  [ErrorCode.ChannelAlreadyIn, "已经在这个频道里了"],
  [ErrorCode.ChannelNameInUse, "同一层里已经有这个名字的频道"],
  [ErrorCode.ChannelNotEmpty, "频道里还有人"],
  [ErrorCode.ChannelCanNotDeleteDefault, "默认频道不能删除"],
  [ErrorCode.ChannelDefaultRequirePermanent, "默认频道必须是永久频道"],
  [ErrorCode.ChannelInvalidFlags, "频道的留存方式不对"],
  [ErrorCode.ChannelParentNotPermanent, "上级频道不是永久的，下面不能建永久频道"],
  [ErrorCode.ChannelMaxClientsReached, "频道已满"],
  [ErrorCode.ChannelMaxFamilyReached, "频道已满"],
  [ErrorCode.ChannelInvalidOrder, "频道位置不对"],
  [ErrorCode.ChannelInvalidPassword, "频道密码不对"],
  [ErrorCode.ServerInvalidPassword, "服务器密码不对"],
  [ErrorCode.DatabaseDuplicateEntry, "已经在这个组里了"],
  [ErrorCode.ParameterInvalidSize, "内容太长或太短"],
  [ErrorCode.FileInvalidPermissions, "文件太大，或者没有上传权限"],
  [ErrorCode.FileAlreadyExists, "已经有同名文件"],
  [ErrorCode.FileNotFound, "文件不存在"],
  [ErrorCode.FileInvalidPath, "文件不存在"],
  [ErrorCode.FileNoSpaceLeftOnDevice, "服务器空间不够"],
  [ErrorCode.FileTransferServerQuotaExceeded, "服务器的流量用完了"],
  [ErrorCode.FileTransferClientQuotaExceeded, "你的流量用完了"],
  [ErrorCode.PermissionInvalidGroupID, "权限组不存在"],
  [ErrorCode.PermissionDuplicateEntry, "已经设置过了"],
  [ErrorCode.PermissionDefaultGroupForbidden, "默认组不能这样改"],
  [ErrorCode.PermissionsGroupNotEmpty, "组里还有人"],
  [ErrorCode.PermissionsInsufficientGroupPower, "你的权限不够改这个组"],
  [ErrorCode.PermissionsInsufficientPermissionPower, "你的权限不够给出这一项"],
  [ErrorCode.PrivilegeKeyInvalid, "权限密钥无效，或者已经用过了"],
]);

/** The server itself said no: trying again changes nothing. */
export const isRefusal = (error) => error instanceof ServerError || error?.cause instanceof ServerError;

/** An error with a message for the user; the original stays in `cause`. */
export function explainError(error) {
  if (error instanceof S3TransferError) {
    const plain = error.status === 404 ? "文件不存在" : error.status === 403 ? "服务器的文件存储拒绝了，过一会儿再试"
      : /insecure|scheme/.test(error.message) ? "服务器的文件存储没有用 https，为了安全没有连接" : "连不上服务器的文件存储";
    return new Error(plain, { cause: error });
  }
  if (!(error instanceof ServerError)) return error;
  let text = TEXT.get(error.code);
  if (error.code === ErrorCode.PermissionsClientInsufficient) {
    text = error.failedPermission ? `没有权限（缺少 ${safeDisplay(error.failedPermission, 80)}）` : "没有权限";
  } else if (error.code === ErrorCode.ClientIsFlooding) {
    const wait = floodWaitMs(error);
    if (wait) text = `操作太快，${Math.ceil(wait / 1000)} 秒后再试`;
  }
  text ??= `服务器拒绝了：${safeDisplay(error.serverMessage, 160)}（${error.code}）`;
  const out = new Error(text, { cause: error });
  out.code = error.code;
  return out;
}

/** The server answers an empty list with an error; read that as []. */
export async function emptyIfNone(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof ServerError
      && (error.code === ErrorCode.DatabaseEmptyResult || error.code === ErrorCode.PermissionEmptyResult)) return [];
    throw error;
  }
}
