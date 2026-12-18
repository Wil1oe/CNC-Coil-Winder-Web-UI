// Colours and shape of the UI, as CSS variables. A host page overrides any of them on an ancestor (they pass into the shadow DOM);
// the defaults below are used otherwise.
export const THEME = {                                      // warm paper
  bg: '#eee5d6', panel: '#faf5ea', inset: '#f3ecde', line: '#dccdb5', text: '#3a2e23', muted: '#857260',
  btn: '#efe3ce', 'btn-line': '#c6b18f', sel: '#a4452a', go: '#4f7a3a', 'go-text': '#ffffff', 'input-bg': '#fffdf8', 'input-text': '#2a2119',
  accent: '#a4452a', highlight: '#b97f0a', err: '#b3261e', warn: '#8a5d00', ok: '#45702f',
  copper: '#b4672a', 'on-copper': '#ffffff', metal: '#a8987f', core: '#c9baa1',
  radius: '3px', font: "13.5px Inter, 'Noto Sans', system-ui, sans-serif",
};
// :where() has no weight, so any rule of the host page wins over these
document.head.insertAdjacentHTML('afterbegin', `<style>:where(:root){${Object.entries(THEME).map(([k, x]) => `--coil-${k}:${x}`).join(';')}}</style>`);
export const v = (name) => `var(--coil-${name}, ${THEME[name]})`;
/** The value in force at `element`, for canvas and WebGL drawing. */
export const themeValue = (element, name) => getComputedStyle(element).getPropertyValue(`--coil-${name}`).trim() || THEME[name];

export const BASE_CSS = `
  *{box-sizing:border-box} :host{color:${v('text')};font:${v('font')}} [hidden]{display:none!important} :host([hidden]){display:none!important}
  section{background:${v('panel')};border:1px solid ${v('line')};border-radius:6px;padding:0 14px 12px;min-width:0}
  h2{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:${v('text')};margin:0 -14px 10px;padding:9px 14px;
    background:color-mix(in srgb, ${v('accent')} 13%, ${v('panel')});border-bottom:2px solid ${v('accent')};border-radius:5px 5px 0 0}
  label{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:5px 0}
  input,select{width:110px;font:inherit;background:transparent;color:${v('text')};border:0;border-bottom:1.5px solid ${v('btn-line')};border-radius:0;padding:2px 4px}
  input{text-align:right} option{background:${v('panel')}}
  button{font:inherit;background:${v('btn')};color:${v('text')};border:1px solid ${v('btn-line')};border-radius:${v('radius')};padding:6px 10px;cursor:pointer;margin:2px}
  button.sel{background:${v('sel')};color:${v('go-text')}} button:disabled{opacity:.45;cursor:default}
  svg{width:100%;background:${v('inset')};border:1px solid ${v('line')};border-radius:${v('radius')};touch-action:none}
  .hint{color:${v('muted')}} .err{color:${v('err')}} .warn{color:${v('warn')}} .ok{color:${v('ok')}}
`;
