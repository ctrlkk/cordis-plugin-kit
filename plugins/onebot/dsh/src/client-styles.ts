export const styles = `
.cordis-onebot-settings {
  --ob-accent: var(--dsw-alias-state-business-primary, Highlight);
  --ob-border: var(--dsw-alias-border-l3, #8885);
  --ob-input: var(--dsw-alias-bg-layer-3, Canvas);
  --ob-panel: color-mix(in srgb, var(--ob-input) 25%, transparent);
  --ob-muted: var(--dsw-alias-label-secondary, GrayText);
  --ob-error: var(--dsw-alias-state-error-primary, #b42318);
  --ob-success: var(--dsw-alias-state-success-secondary, #008047);
  container: cordis-onebot / inline-size;
  display: grid;
  gap: 14px;
  line-height: 1.45;
}
.cordis-onebot-settings :is(h3, h4, p, fieldset) { margin: 0; }
.cordis-onebot-settings :is(form, fieldset, .field, .panel, .channel-copy) { min-width: 0; }
.cordis-onebot-settings :is(p, output, code) { overflow-wrap: anywhere; }
.cordis-onebot-settings form { display: grid; gap: 14px; }
.cordis-onebot-settings .channel-bar {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 12px;
  padding: 12px 16px;
  border: 1px solid var(--ob-border);
  border-radius: 12px;
  background: linear-gradient(110deg, color-mix(in srgb, var(--ob-accent) 9%, var(--ob-panel)), var(--ob-panel) 70%);
}
.cordis-onebot-settings .channel-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 11px;
  color: var(--ob-accent);
  background: color-mix(in srgb, var(--ob-accent) 14%, transparent);
}
.cordis-onebot-settings .channel-copy h3 { font-size: 1.14em; font-weight: 650; }
.cordis-onebot-settings .channel-copy p { margin-top: 2px; }
.cordis-onebot-settings :is(.channel-controls, .setup-title, .field-title, .actions, .token-controls) {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cordis-onebot-settings .channel-controls { justify-self: end; }
.cordis-onebot-settings .badge, .cordis-onebot-settings .version {
  width: max-content;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--ob-muted);
  background: color-mix(in srgb, var(--ob-input) 65%, transparent);
  font-size: 0.84em;
  font-variant-numeric: tabular-nums;
}
.cordis-onebot-settings .channel-controls .badge { display: inline-flex; align-items: center; gap: 6px; }
.cordis-onebot-settings .channel-controls .badge::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.cordis-onebot-settings .badge[data-enabled=true] {
  color: var(--ob-success);
  background: color-mix(in srgb, var(--ob-success) 10%, transparent);
}
.cordis-onebot-settings .visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.cordis-onebot-settings .switch { position: relative; display: grid; cursor: pointer; }
.cordis-onebot-settings .track {
  display: flex;
  align-items: center;
  width: 40px;
  height: 24px;
  box-sizing: border-box;
  padding: 3px;
  border: 1px solid var(--ob-border);
  border-radius: 999px;
  color: var(--ob-muted);
  background: var(--ob-input);
}
.cordis-onebot-settings .track::before {
  content: "";
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: currentColor;
}
.cordis-onebot-settings .switch input:checked ~ .track {
  justify-content: end;
  color: var(--dsw-alias-label-primary-foreground, HighlightText);
  background: var(--dsw-alias-button-primary-fill, Highlight);
}
.cordis-onebot-settings .switch:has(:disabled) { cursor: default; opacity: 0.6; }
.cordis-onebot-settings .panels { display: grid; gap: 14px; align-items: start; }
.cordis-onebot-settings .panel {
  display: grid;
  gap: 12px;
  padding: 15px 16px;
  border: 1px solid var(--ob-border);
  border-radius: 12px;
  background: var(--ob-panel);
}
.cordis-onebot-settings .panel-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.06em;
  font-weight: 650;
}
.cordis-onebot-settings :is(.panel-heading, .mode) > svg { flex-shrink: 0; color: var(--ob-accent); }
.cordis-onebot-settings .modes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 142px), 1fr));
  gap: 8px;
  padding: 0;
  border: 0;
}
.cordis-onebot-settings .mode {
  position: relative;
  display: grid;
  align-content: start;
  gap: 3px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--ob-border);
  border-radius: 8px;
  cursor: pointer;
}
.cordis-onebot-settings .mode:not(:has(:disabled)):hover {
  background: color-mix(in srgb, var(--ob-accent) 6%, transparent);
}
.cordis-onebot-settings .mode[data-selected=true] {
  background: color-mix(in srgb, var(--ob-accent) 11%, transparent);
  border-color: color-mix(in srgb, var(--ob-accent) 65%, var(--ob-border));
}
.cordis-onebot-settings .mode:has(:disabled) { cursor: default; }
.cordis-onebot-settings .mode-title { font-weight: 600; overflow-wrap: anywhere; }
.cordis-onebot-settings .mode-icon { margin-bottom: 3px; }
.cordis-onebot-settings .mode-check { position: absolute; top: 10px; right: 11px; }
.cordis-onebot-settings .field { display: grid; align-content: start; gap: 5px; }
.cordis-onebot-settings :is(.field > label, .field-title label) { font-weight: 550; }
.cordis-onebot-settings .field-title, .cordis-onebot-settings .setup-title { justify-content: space-between; }
.cordis-onebot-settings .optional { margin-inline-start: 3px; color: var(--ob-muted); font-size: 0.86em; font-weight: 400; }
.cordis-onebot-settings :is(input:not([type=checkbox], [type=radio]), textarea, button) {
  min-height: 34px;
  box-sizing: border-box;
  min-width: 0;
  padding: 6px 10px;
  color: inherit;
  background: var(--ob-input);
  border: 1px solid var(--ob-border);
  border-radius: 7px;
  font: inherit;
}
.cordis-onebot-settings :is(input:not([type=checkbox], [type=radio]), textarea) {
  width: 100%;
  background: color-mix(in srgb, var(--ob-input) 72%, transparent);
}
.cordis-onebot-settings :is(input, textarea)::placeholder { color: var(--ob-muted); opacity: 0.8; }
.cordis-onebot-settings textarea { display: block; resize: vertical; }
.cordis-onebot-settings .hint { color: var(--ob-muted); font-size: 0.9em; }
.cordis-onebot-settings .setup {
  display: grid;
  gap: 7px;
  padding-top: 11px;
  border-top: 1px solid var(--ob-border);
}
.cordis-onebot-settings .agreement-links { display: flex; flex-wrap: wrap; gap: 5px 12px; font-size: 0.9em; }
.cordis-onebot-settings .check { display: flex; align-items: start; gap: 8px; cursor: pointer; }
.cordis-onebot-settings .check input {
  flex-shrink: 0;
  margin: 0.23em 0 0;
  accent-color: var(--ob-accent);
}
.cordis-onebot-settings .check:has(:disabled) { cursor: default; color: var(--ob-muted); }
.cordis-onebot-settings .install {
  margin-top: 2px;
  border: 1px solid var(--ob-border);
  border-radius: 8px;
}
.cordis-onebot-settings .install summary {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  list-style: none;
  cursor: pointer;
}
.cordis-onebot-settings .install summary::-webkit-details-marker { display: none; }
.cordis-onebot-settings .install summary > svg { margin-inline-start: auto; flex-shrink: 0; }
.cordis-onebot-settings .install[open] summary > svg { transform: rotate(180deg); }
.cordis-onebot-settings .install-body { display: grid; gap: 7px; padding: 4px 10px 10px; }
.cordis-onebot-settings .save-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  min-height: 40px;
}
.cordis-onebot-settings .save-status { flex: 1 1 220px; }
.cordis-onebot-settings .actions { justify-content: end; flex-wrap: wrap; margin-inline-start: auto; }
.cordis-onebot-settings .token-controls { flex-wrap: wrap; align-items: end; }
.cordis-onebot-settings .token-controls .field { flex: 1 1 240px; }
.cordis-onebot-settings button { justify-self: start; }
.cordis-onebot-settings .primary {
  padding-inline: 14px;
  font-weight: 650;
  background: var(--dsw-alias-button-primary-fill, Highlight);
  color: var(--dsw-alias-label-primary-foreground, HighlightText);
}
.cordis-onebot-settings .primary:not(:disabled):hover { background: var(--dsw-alias-button-primary-hover, Highlight); }
.cordis-onebot-settings button:not(:disabled) { cursor: pointer; }
.cordis-onebot-settings button:disabled { opacity: 0.55; }
.cordis-onebot-settings :focus-visible,
.cordis-onebot-settings .mode:has(:focus-visible),
.cordis-onebot-settings .switch:has(:focus-visible) .track {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ob-accent));
  outline-offset: 2px;
}
.cordis-onebot-settings [aria-invalid=true] { border-color: var(--ob-error); }
.cordis-onebot-settings .error { color: var(--ob-error); font-size: 0.9em; }
.cordis-onebot-settings .success { color: var(--ob-success); }
.cordis-onebot-settings a { color: var(--dsw-alias-link, LinkText); text-decoration: underline; text-underline-offset: 2px; }
@container cordis-onebot (min-width: 690px) {
  .cordis-onebot-settings .panels { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); }
}
@container cordis-onebot (max-width: 400px) {
  .cordis-onebot-settings .channel-bar { grid-template-columns: auto minmax(0, 1fr); }
  .cordis-onebot-settings .channel-controls { grid-column: 2; justify-self: start; }
}
@media (forced-colors: active) {
  .cordis-onebot-settings .mode[data-selected=true] { border-color: Highlight; }
  .cordis-onebot-settings .track::before { forced-color-adjust: none; background: ButtonText; }
}
`;
