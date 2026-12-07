import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, PageHeader, TagInput, TextButton } from "cordis-plugin-sdk/ui";
import { useState } from "react";
import type { JmSnapshot } from "../../shared/config.ts";
import css from "./style.module.css?plugin";

interface Draft {
  api_domains: string[];
  image_domains: string[];
  username: string;
  password: string;
}

function draftOf(snapshot: JmSnapshot): Draft {
  return {
    api_domains: snapshot.api_domains,
    image_domains: snapshot.image_domains,
    username: snapshot.username,
    password: "",
  };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function DomainSection({
  title,
  description,
  hint,
  placeholder,
  value,
  builtin,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  hint: string;
  placeholder: string;
  value: string[];
  builtin: string[];
  disabled?: boolean;
  onChange: (update: (value: string[]) => string[]) => void;
}) {
  return (
    <section aria-labelledby="jm-domain-title">
      <h3 id="jm-domain-title">{title}</h3>
      <p className="muted">{description}</p>
      <Field label={`${title}（自定义，可选）`} htmlFor={`jm-${title}`}>
        <TagInput
          value={value}
          placeholder={placeholder}
          ariaLabel={`添加${title}`}
          disabled={disabled}
          onChange={onChange}
        />
      </Field>
      <p className="muted">
        内置回退域名：{builtin.join("、")}
        {hint}
      </p>
    </section>
  );
}

export function JmPage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<JmSnapshot>(apiBase);
  // 草稿基于某一份服务端快照；快照变化（例如别处保存后）时丢弃未保存的修改。
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? JSON.stringify(draftOf(data)) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    const result = await request("/config", "PUT", current, "保存 JM 配置失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));
  const loginLabel =
    data &&
    {
      logged_out: "未登录",
      logging_in: "账号已保存，登录中…",
      logged_in: `已登录：${data.username}`,
      failed: "登录失败",
    }[data.login_status];

  return (
    <section className={`plugin-page ${css.page}`} aria-label="JM 工具">
      <PageHeader
        title={meta.name}
        description={meta.description}
        onBack={() => navigate(null)}
        actions={
          <Button disabled={busy || !current || !dirty} onClick={() => void save()}>
            {busy ? "处理中…" : "保存配置"}
          </Button>
        }
      />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && <p className="muted">正在读取 JM 配置…</p>}
      {data && current && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>JM（禁漫）账号</span>
              </div>
              <p className="muted">部分专辑与更高清晰度需要登录后才能访问；账号保存在本地插件数据目录。</p>
            </div>
            <output className={data.logged_in ? "jm-login-ok" : "muted"}>{loginLabel}</output>
          </div>
          <div className="channel-card-body">
            <Field label="用户名（可选）" htmlFor="jm-username">
              <Input
                id="jm-username"
                value={current.username}
                autoComplete="off"
                placeholder="JM 站点账号用户名或邮箱"
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, username: event.target.value }))}
              />
            </Field>
            <Field label="密码（可选）" htmlFor="jm-password">
              <Input
                id="jm-password"
                type="password"
                value={current.password}
                autoComplete="new-password"
                placeholder={data.has_password ? "已保存（留空保持不变）" : "JM 站点账号密码"}
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, password: event.target.value }))}
              />
            </Field>
            <p className="muted">保存后自动登录。登录失败时仍可访问公开内容。更换账号时请同时填写新密码。</p>
            {data.login_error && <Alert tone="fail">{data.login_error}</Alert>}
            {data.username && data.has_password && data.login_status !== "logging_in" && (
              <Button
                type="button"
                disabled={busy || dirty}
                onClick={() => void request("/login", "POST", undefined, "无法发起 JM 登录。")}
              >
                {data.logged_in ? "重新登录" : "重试登录"}
              </Button>
            )}
          </div>
        </div>
      )}
      {data && current && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>JM（禁漫）站点域名</span>
              </div>
              <p className="muted">域名失效时在此更新，无需改动代码；保存后立即对全部工具生效。</p>
            </div>
            <TextButton
              type="button"
              disabled={busy || (!current.api_domains.length && !current.image_domains.length)}
              onClick={() => edit((value) => ({ ...value, api_domains: [], image_domains: [] }))}
            >
              清空自定义域名
            </TextButton>
          </div>
          <div className="channel-card-body">
            <DomainSection
              title="API 域名"
              description="JM 移动端接口（搜索 / 专辑 / 章节）使用的域名。"
              hint="留空时启动后会自动从域名服务器获取最新列表，获取失败则使用内置域名；配置了自定义域名后不再自动获取，完全以配置为准。"
              placeholder="输入主机名后按回车，如 www.cdnhjk.net"
              value={current.api_domains}
              builtin={data.builtin_api_domains}
              disabled={busy}
              onChange={(update) => edit((value) => ({ ...value, api_domains: update(value.api_domains) }))}
            />
            <DomainSection
              title="图片域名"
              description="章节图片 CDN 域名，下载 jm_download 的图片时按列表顺序轮换重试。"
              hint="留空时使用内置域名；自定义域名优先于内置域名。"
              placeholder="输入主机名后按回车，如 cdn-msp.jmapiproxy1.cc"
              value={current.image_domains}
              builtin={data.builtin_image_domains}
              disabled={busy}
              onChange={(update) => edit((value) => ({ ...value, image_domains: update(value.image_domains) }))}
            />
            <Alert tone="info">
              JM 域名经常因屏蔽而更换：当工具持续报「JM API 全部域名请求失败」时，从站点发布页或 jmcomic
              库获取最新域名填入上方列表即可。
            </Alert>
          </div>
        </div>
      )}
    </section>
  );
}
