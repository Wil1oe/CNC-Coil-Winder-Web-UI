// Colours and shape of the UI, as CSS variables. A host page overrides any of them on an ancestor (they pass into the shadow DOM);
// the defaults below are used otherwise.
export const THEME = {
  bg: '#14171c', panel: '#1a2029', inset: '#0f141a', line: '#2c343f', text: '#d5dbe3', muted: '#8d99a8',
  btn: '#27303c', 'btn-line': '#3a4554', sel: '#2d5d8f', go: '#2f7d4f', 'go-text': '#ffffff', 'input-bg': '#ffffff', 'input-text': '#111111',
  accent: '#4ea1ff', highlight: '#f0a030', err: '#ff7b72', warn: '#e3b341', ok: '#56d364',
  copper: '#b8732f', 'on-copper': '#ffffff', metal: '#c9d1d9', core: '#6c7a89',
  radius: '5px', font: '13px system-ui, sans-serif',
};
export const v = (name) => `var(--coil-${name}, ${THEME[name]})`;
/** The value in force at `element`, for canvas and WebGL drawing. */
export const themeValue = (element, name) => getComputedStyle(element).getPropertyValue(`--coil-${name}`).trim() || THEME[name];

export const BASE_CSS = `
  *{box-sizing:border-box} :host{color:${v('text')};font:${v('font')}} [hidden]{display:none!important} :host([hidden]){display:none!important}
  h2{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:${v('muted')};margin:14px 0 6px}
  label{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:4px 0}
  input,select{width:110px;font:inherit;background:${v('input-bg')};color:${v('input-text')};border:1px solid ${v('btn-line')};border-radius:${v('radius')};padding:2px 4px}
  button{font:inherit;background:${v('btn')};color:${v('text')};border:1px solid ${v('btn-line')};border-radius:${v('radius')};padding:6px 10px;cursor:pointer;margin:2px}
  button.sel{background:${v('sel')};color:${v('go-text')}} button:disabled{opacity:.45;cursor:default}
  svg{width:100%;background:${v('inset')};border-radius:${v('radius')};touch-action:none}
  .hint{color:${v('muted')}} .err{color:${v('err')}} .warn{color:${v('warn')}} .ok{color:${v('ok')}}
`;
