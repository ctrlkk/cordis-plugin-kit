import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, PageHeader, TextButton } from "cordis-plugin-sdk/ui";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import type { BilibiliSnapshot } from "../../shared/config.ts";

export function BilibiliPage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<BilibiliSnapshot>(apiBase, 2_000);
  const [sessdata, setSessdata] = useState("");
  const authorization = data?.authorization;
  const authorizing =
    authorization?.status === "generating" ||
    authorization?.status === "waiting" ||
    authorization?.status === "scanned";

  async function save(value: string) {
    const result = await request("/config", "PUT", { sessdata: value }, "保存哔哩哔哩会话失败。");
    if (result) setSessdata("");
  }

  return (
    <section className="plugin-page" aria-label={meta.name}>
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && <p className="muted">正在读取哔哩哔哩配置…</p>}
      {data && authorization && (
        <form
          className="channel-card"
          onSubmit={(event) => {
            event.preventDefault();
            const value = sessdata.trim();
            if (value && !busy) void save(value);
          }}
        >
          <div className="channel-card-head">
            <div>
              <div className="channel-title">哔哩哔哩账号会话</div>
              <p className="muted">公开内容可直接使用；部分字幕和视频数据需要账号会话。</p>
            </div>
            <output className="muted">{data.has_sessdata ? "已保存会话" : "未配置会话"}</output>
          </div>
          <div className="channel-card-body">
            <section className="channel-panel" aria-labelledby="bilibili-authorization-title">
              <div>
                <h3 id="bilibili-authorization-title">使用哔哩哔哩 App 扫码授权</h3>
                <p className="muted">在手机上确认后，会话将保存在本地插件数据目录，并供此插件的工具使用。</p>
                {authorization.status === "generating" && <Alert tone="info">正在生成授权二维码…</Alert>}
                {authorization.status === "scanned" && <Alert tone="info">已扫码，请在手机上确认授权。</Alert>}
                {authorization.status === "authorized" && <Alert tone="ok">扫码授权成功，会话已保存。</Alert>}
                {authorization.status === "expired" && <Alert tone="warn">二维码已过期，请重新扫码。</Alert>}
                {authorization.status === "failed" && <Alert tone="fail">{authorization.error}</Alert>}
                <div className="inline-actions">
                  {authorizing ? (
                    <TextButton
                      type="button"
                      disabled={busy}
                      onClick={() => void request("/authorization", "DELETE", undefined, "取消哔哩哔哩授权失败。")}
                    >
                      取消扫码
                    </TextButton>
                  ) : (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void request("/authorization", "POST", undefined, "无法发起哔哩哔哩授权。")}
                    >
                      {data.has_sessdata ? "重新扫码授权" : "生成授权二维码"}
                    </Button>
                  )}
                </div>
              </div>
              {authorization.status === "waiting" && (
                <div className="channel-qr">
                  <QRCodeSVG
                    value={authorization.qr_url}
                    size={164}
                    level="M"
                    marginSize={4}
                    title="哔哩哔哩授权二维码"
                  />
                </div>
              )}
            </section>
            <Field label="SESSDATA（可选）" htmlFor="bilibili-sessdata">
              <Input
                id="bilibili-sessdata"
                type="password"
                autoComplete="new-password"
                maxLength={4096}
                placeholder={data.has_sessdata ? "输入新值以替换已保存的会话" : "粘贴 SESSDATA 的值"}
                disabled={busy}
                value={sessdata}
                onChange={(event) => setSessdata(event.target.value)}
              />
            </Field>
            <p className="muted">
              在浏览器登录 bilibili.com 后，从站点 Cookie 中复制 SESSDATA
              的值。会话保存在本地插件数据目录，保存后不再显示。
            </p>
            <div>
              <Button type="submit" disabled={busy || !sessdata.trim()}>
                {busy ? "处理中…" : "保存会话"}
              </Button>
              {data.has_sessdata && (
                <TextButton type="button" disabled={busy} onClick={() => void save("")}>
                  清除会话
                </TextButton>
              )}
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
