import { QRCodeSVG } from "qrcode.react";
import type { QQBotBindingStatus } from "../../shared/types.ts";

interface QQBotBindingProps {
  binding?: QQBotBindingStatus;
  hasCredentials: boolean;
  busy: boolean;
  actionError: string;
  onStart(): void;
  onCancel(): void;
}

const bindingLabels: Record<QQBotBindingStatus["status"], string> = {
  idle: "使用手机 QQ 扫码授权，绑定成功后会自动启用连接。",
  creating: "正在获取二维码…",
  waiting: "请使用手机 QQ 扫码并确认绑定。",
  bound: "绑定成功，凭证已保存，连接已启用。",
  expired: "本次绑定已超时，请重新获取二维码。",
  error: "绑定失败。",
};

export function QQBotBinding({ binding, hasCredentials, busy, actionError, onStart, onCancel }: QQBotBindingProps) {
  const active = binding?.status === "creating" || binding?.status === "waiting";
  return (
    <section className="qqbot-binding" aria-labelledby="qqbot-binding-title">
      <div className="section-heading"><h2 id="qqbot-binding-title">扫码绑定</h2></div>
      <p className="muted" role="status">{binding ? bindingLabels[binding.status] : "正在读取绑定状态…"}</p>
      {active && hasCredentials && <p className="muted">新绑定成功后会替换当前保存的凭证。</p>}
      {binding?.status === "waiting" && (
        <div className="qqbot-binding-code">
          <QRCodeSVG value={binding.url} size={168} marginSize={4} title="QQ Bot 绑定二维码" />
          <a className="text-button" href={binding.url} target="_blank" rel="noopener noreferrer">
            打开 QQ 授权页
          </a>
        </div>
      )}
      <div className="inline-actions">
        {active ? (
          <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>取消绑定</button>
        ) : (
          <button type="button" className="button" disabled={!binding || busy} onClick={onStart}>
            {hasCredentials ? "重新扫码绑定" : "获取绑定二维码"}
          </button>
        )}
      </div>
      {binding?.status === "error" && <p className="error" role="alert">{binding.error}</p>}
      {actionError && <p className="error" role="alert">{actionError}</p>}
    </section>
  );
}
