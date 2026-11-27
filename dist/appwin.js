(function(){'use strict';var y=2,k=1,E="appwin-host",b="appwin-panel";function c(e){return {v:y,from:E,...e}}function m(e){return {v:y,from:b,...e}}function U(e,t){if(typeof e!="object"||e===null)return null;let n=e;return n.from!==t||n.v!==y&&n.v!==k?null:n}function w(e){let t=U(e,b);if(!t)return null;switch(t.type){case "ready":return typeof t.primary!="string"||typeof t.primaryForeground!="string"?null:m({type:"ready",primary:t.primary,primaryForeground:t.primaryForeground});case "unread":return typeof t.count!="number"||!Number.isFinite(t.count)?null:m({type:"unread",count:Math.max(0,Math.trunc(t.count))});case "close":return m({type:"close"});default:return null}}var x={openMessenger:"Open the support messenger",closeMessenger:"Close the support messenger",messenger:"Support messenger"},C={openMessenger:"Ouvrir la messagerie d'assistance",closeMessenger:"Fermer la messagerie d'assistance",messenger:"Messagerie d'assistance"},T={en:x,fr:C};function v(e){let t=(e??"").toLowerCase().split("-")[0];return t&&T[t]||x}function A(e){let t=[],n=false;return {post(o){n?e(o):t.push(o);},open(){if(!n){n=true;for(let o of t.splice(0))e(o);}}}}function M(e,t){let n=false,o=false,p=false,a=false,d=()=>{n||(n=true,t.mountPanel());},g=()=>{let l=p&&o;l!==a&&(a=l,t.showPanel(l));},r=l=>{p=l,l&&d(),g();};return e.launcher&&d(),{open:()=>r(true),close:()=>r(false),toggle:()=>r(!p),ready(){o||(o=true,e.launcher&&t.showLauncher(),g());},get isOpen(){return a},get isMounted(){return n}}}function L(e){return e===null?true:!["false","off","0"].includes(e.trim().toLowerCase())}var I="2147483000",O=480;function P(){let e=document.currentScript??document.querySelector("script[data-appwin-app-id]");if(!e)return null;let t=e.getAttribute("data-appwin-app-id");if(!t)return null;let n=e.getAttribute("data-appwin-panel-url")??new URL("panel.js",e.src||location.href).toString();return {appId:t,panelScriptUrl:n,apiUrl:e.getAttribute("data-appwin-api-url"),gatewayUrl:e.getAttribute("data-appwin-gateway-url"),externalId:e.getAttribute("data-appwin-external-id")??e.getAttribute("data-appwin-user-id"),launcher:L(e.getAttribute("data-appwin-launcher"))}}function h(e){return e.replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;")}function H(e){let t=[["data-app-id",e.appId],["data-host-origin",location.origin],["data-api-url",e.apiUrl],["data-gateway-url",e.gatewayUrl],["data-external-id",e.externalId]].filter(o=>typeof o[1]=="string"&&o[1]!=="").map(([o,p])=>` ${o}="${h(p)}"`).join("");return `<!doctype html><html lang="${h(document.documentElement.lang||"en")}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>Appwin</title></head><body><div id="root"></div><script src="${h(e.panelScriptUrl)}"${t}></script></body></html>`}function R(){return `
    :host { all: initial; }
    button, iframe { box-sizing: border-box; }
    .launcher {
      position: fixed;
      right: 20px;
      bottom: 20px;
      width: 56px;
      height: 56px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: #1f1f1f;
      color: #fff;
      cursor: pointer;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24);
      display: none;
      align-items: center;
      justify-content: center;
      transition: transform 120ms ease, opacity 120ms ease;
    }
    .launcher[data-visible='true'] { display: flex; }
    .launcher:hover { transform: scale(1.05); }
    .launcher:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
    .launcher svg { width: 26px; height: 26px; display: block; }
    .launcher .close { display: none; }
    .launcher[data-open='true'] .open { display: none; }
    .launcher[data-open='true'] .close { display: block; }
    .badge {
      position: absolute;
      top: -2px;
      right: -2px;
      min-width: 20px;
      height: 20px;
      padding: 0 5px;
      border-radius: 10px;
      background: #ef4444;
      color: #fff;
      font: 600 12px/20px system-ui, sans-serif;
      display: none;
    }
    .badge[data-count]:not([data-count='0']) { display: block; }
    .panel {
      position: fixed;
      right: 20px;
      bottom: 88px;
      width: 400px;
      height: min(680px, calc(100vh - 120px));
      border: 0;
      border-radius: 16px;
      box-shadow: 0 8px 40px rgba(0, 0, 0, 0.18);
      background: #fff;
      /* "display: none" still loads the document, so the panel boots and
         fetches its config while the page is untouched. The launcher only
         appears once that config is in, in the studio's own colours. */
      display: none;
    }
    /* No launcher under it: the panel takes the bubble's corner. */
    .panel[data-launcher='false'] {
      bottom: 20px;
      height: min(680px, calc(100vh - 40px));
    }
    .panel[data-open='true'] {
      display: block;
      transform-origin: bottom right;
      animation: appwin-panel-open 240ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes appwin-panel-open {
      from { opacity: 0; transform: translateY(12px) scale(0.96); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @media (max-width: ${O}px) {
      .panel[data-open='true'] {
        inset: 0;
        width: 100%;
        height: 100%;
        border-radius: 0;
        transform-origin: bottom center;
        animation-name: appwin-panel-open-sheet;
      }
      .launcher[data-open='true'] { display: none; }
    }
    @keyframes appwin-panel-open-sheet {
      from { opacity: 0; transform: translateY(24px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @media (prefers-reduced-motion: reduce) {
      .launcher { transition: none; }
      .panel[data-open='true'] { animation: none; }
    }
  `}function N(){return `
    <svg class="open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z" />
    </svg>
    <svg class="close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
         stroke-linecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  `}function W(e){let t=v(document.documentElement.lang||navigator.language),n=document.createElement("div");n.style.setProperty("position","relative","important"),n.style.setProperty("z-index",I,"important"),n.setAttribute("data-appwin-widget",""),document.body.appendChild(n);let o=n.attachShadow({mode:"closed"}),p=document.createElement("style");p.textContent=R();let a=document.createElement("button");a.className="launcher",a.type="button",a.setAttribute("aria-label",t.openMessenger),a.innerHTML=`${N()}<span class="badge" data-count="0"></span>`;let d=a.querySelector(".badge");o.append(p,a);let g=location.origin,r=null,l=A(s=>{r?.contentWindow?.postMessage(s,g);}),f=l.post,u=M({launcher:e.launcher},{mountPanel(){r=document.createElement("iframe"),r.className="panel",r.title=t.messenger,r.setAttribute("sandbox","allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"),r.srcdoc=H(e),e.launcher||(r.dataset.launcher="false"),o.append(r);},showPanel(s){r&&(r.dataset.open=String(s),a.dataset.open=String(s),a.setAttribute("aria-label",s?t.closeMessenger:t.openMessenger),f(c({type:s?"open":"close"})),s&&r.focus());},showLauncher(){a.dataset.visible="true";}});return a.addEventListener("click",()=>u.toggle()),window.addEventListener("message",s=>{if(!r||s.origin!==g||s.source!==r.contentWindow)return;let i=w(s.data);if(i)switch(i.type){case "ready":l.open(),a.style.background=i.primary,a.style.color=i.primaryForeground,u.ready();break;case "unread":d.dataset.count=String(i.count),d.textContent=i.count>9?"9+":String(i.count);break;case "close":u.close();break}}),{open:u.open,close:u.close,toggle:u.toggle,identify:(s,i)=>f(c({type:"identify",externalId:s,...i?{attributes:i}:{}})),updateUser:s=>f(c({type:"updateUser",attributes:s})),logout:()=>f(c({type:"logout"})),reset:()=>f(c({type:"logout"}))}}var S=P();if(S){let e=()=>{let t=W(S);window.Appwin=t;};document.body?e():document.addEventListener("DOMContentLoaded",e,{once:true});}else typeof console<"u"&&console.warn("[appwin] missing `data-appwin-app-id` on the script tag, widget not started.");})();