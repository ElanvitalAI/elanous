// PAGE-KIT — the one sheet every kit page is drawn with. It names only the theme's colors, so a theme change is a change of values.
// Sizes: three for the body and one for the first headline; no small text above 13px's floor (learned from google-gemini/demolab,
// skills/gemini-frontend-design, Apache-2.0: the numbers, not the text). The layouts are our own.
export const PAGE_KIT_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:400 1.0625rem/1.7 var(--font);word-break:keep-all;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,dl,dd,ol,ul,figure,table{margin:0;padding:0}
h1,h2,h3{font-weight:800;text-wrap:balance;letter-spacing:-.03em}
h1{font-size:clamp(2.75rem,8.4vw,8rem);line-height:1.06}
h2{font-size:clamp(1.875rem,3.6vw,3.25rem);line-height:1.18}
h3{font-size:1.0625rem;line-height:1.5;letter-spacing:-.01em}
p{text-wrap:pretty;max-width:38em}
a{color:inherit}
small,.note,th,figcaption{font-size:.875rem;line-height:1.55;color:var(--muted)}
ol,ul{list-style:none}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
:root{--gap:clamp(1.25rem,4.2vw,4.5rem);--room:clamp(5rem,11vw,10.5rem)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:3.25rem;padding:.6rem 1.7rem;border:0;border-radius:var(--radius);background:var(--accent);color:var(--accent-on);font:700 1.0625rem/1.3 var(--font);text-decoration:none;cursor:pointer;transition:transform .18s cubic-bezier(.22,1,.36,1),background-color .18s}
.btn:hover{transform:translateY(-2px);background:color-mix(in oklab,var(--accent) 88%,var(--fg))}
.top{position:relative;z-index:2;display:flex;align-items:center;gap:clamp(1rem,2.4vw,2.5rem);padding:1.1rem var(--gap)}
.top>:first-child{margin-right:auto;font-size:1.375rem;font-weight:800;letter-spacing:-.03em;text-decoration:none;white-space:nowrap}
.top nav{display:flex;gap:clamp(1rem,2.2vw,2.25rem)}
.top nav a{text-decoration:none;white-space:nowrap}
.top nav a:hover{text-decoration:underline;text-underline-offset:.4em}
.top .btn{min-height:2.75rem;padding:.4rem 1.15rem;font-size:1rem;white-space:nowrap}
.art{position:relative;overflow:hidden;background:color-mix(in oklab,var(--accent) 18%,var(--bg))}
.art>svg,.art>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.hero p{font-size:clamp(1.0625rem,1.5vw,1.25rem);max-width:30em}
.hero-stage{display:grid;grid-template-columns:1fr auto;gap:clamp(1.5rem,3vw,2.5rem) var(--gap);padding-top:clamp(1.5rem,4vw,3.5rem)}
.hero-stage h1{grid-column:1/-1;padding:0 var(--gap)}
.hero-stage p{padding-left:var(--gap)}
.hero-stage .btn{margin-right:var(--gap);align-self:start}
.hero-stage .art{grid-column:1/-1;height:clamp(19rem,52svh,40rem)}
.hero-cover{position:relative;display:grid;min-height:min(56rem,calc(100svh - 5rem));align-items:end}
.hero-cover .art{position:absolute;inset:0}
.hero-cover .words{position:relative;display:grid;gap:1.5rem;justify-items:start;width:min(100%,62rem);padding:clamp(1.75rem,4vw,3.75rem) clamp(1.5rem,5vw,5rem) clamp(1.75rem,3.4vw,3rem) var(--gap);background:var(--bg);border-top-right-radius:calc(var(--radius)*2.5)}
.hero-cover h1{font-size:clamp(2.6rem,6.6vw,6.25rem)}
.hero-tall{display:grid;grid-template-columns:minmax(0,8fr) minmax(0,5fr);min-height:min(56rem,calc(100svh - 5rem))}
.hero-tall .words,.hero-nook .words{display:grid;align-content:center;justify-items:start;gap:1.6rem;padding:clamp(1.5rem,4vw,4rem) var(--gap)}
.hero-tall .words{align-content:end}
.hero .words>div>*+.btn{margin-top:1.6rem}
.hero-tall .facts{margin-top:clamp(1.5rem,4vw,3.5rem)}
.hero-tall h1{font-size:clamp(2.75rem,7.2vw,7rem)}
.hero-tall .art{border-top-left-radius:calc(var(--radius)*6)}
.hero-nook{display:grid;grid-template-columns:minmax(0,6fr) minmax(0,5fr)}
.hero-nook .words{padding-right:0}
.hero-nook h1{font-size:clamp(2.75rem,5.8vw,5.75rem)}
.hero-nook .art{margin:clamp(.5rem,1.5vw,1.5rem) var(--gap) clamp(1.5rem,3vw,3rem);height:clamp(22rem,min(48vw,calc(100svh - 15rem)),44rem)}
.hero-nook .facts{grid-column:1/-1;width:auto;margin:0 var(--gap);padding:1.4rem 0 1.6rem;border-bottom:1px solid var(--border)}
[data-cut=arch] .hero-nook .art{border-radius:999px 999px calc(var(--radius)*1.5) calc(var(--radius)*1.5)}
[data-cut=soft] .hero-nook .art{border-radius:calc(var(--radius)*2.5)}
[data-cut=leaf] .hero-nook .art{border-radius:clamp(5rem,14vw,13rem) var(--radius)}
[data-cut=flat] .hero-nook .art{border-radius:var(--radius)}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:1rem 2rem;width:100%;padding-top:1.3rem;border-top:1px solid var(--border)}
.facts dt{font-size:.875rem;color:var(--muted)}
.facts dd{font-weight:700;line-height:1.45}
.hero-frame{display:grid;justify-items:center;gap:1.6rem;padding:clamp(2rem,5vw,4.5rem) var(--gap) 0;text-align:center}
.hero-frame .art{width:100%;height:clamp(18rem,50svh,38rem);margin-top:1.4rem;border-radius:calc(var(--radius)*2.5)}
.hero-index{padding:clamp(2rem,6vw,6rem) var(--gap) 0}
.hero-index h1{font-size:clamp(3.25rem,13vw,13rem);line-height:.98;letter-spacing:-.055em}
.hero-index>p{margin:1.75rem 0 clamp(2.5rem,6vw,5rem)}
.works{border-top:2px solid var(--fg)}
.works li{border-bottom:1px solid var(--border)}
.works a{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,5fr) auto clamp(6.5rem,17vw,16rem);gap:1rem 2rem;align-items:center;padding:.9rem 0;text-decoration:none;transition:padding .25s cubic-bezier(.22,1,.36,1)}
.works a:hover{padding-left:1rem}
.works strong{font-size:clamp(1.25rem,2.4vw,2rem);line-height:1.25;letter-spacing:-.02em}
.works .art{aspect-ratio:16/9;border-radius:var(--radius)}
.hero-date{background:var(--accent);color:var(--accent-on)}
.hero-date .top{color:var(--accent-on)}
.hero-date .btn,.band .btn{background:var(--accent-on);color:var(--accent)}
.hero-date .words{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:clamp(1.5rem,3vw,3rem) var(--gap);align-items:end;padding:clamp(1.5rem,5vw,5rem) var(--gap) clamp(2rem,4vw,4rem)}
.hero-date h1,.hero-date p{grid-column:1/-1}
.hero-date .words>.btn{justify-self:end}
.hero-date dl{display:flex;flex-wrap:wrap;gap:1rem clamp(1.5rem,4vw,4rem)}
.hero-date dt{font-size:.9375rem}
.hero-date dd{font-size:clamp(1.25rem,2.4vw,2rem);font-weight:800;line-height:1.3;letter-spacing:-.02em}
.hero-date .art{height:clamp(14rem,36svh,26rem)}
.sec{padding:var(--room) var(--gap) 0}
.sec>h2{margin-bottom:clamp(2rem,4vw,3.5rem)}
.say{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,4fr);gap:2rem var(--gap);align-items:end}
.say>h2{margin:0;font-size:clamp(1.875rem,4.6vw,4.25rem)}
.list{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,8fr);gap:2rem var(--gap);align-items:start}
.list>:first-child{position:sticky;top:2rem;display:grid;gap:1rem}
.list dl{border-top:2px solid var(--fg)}
.list dl>div{display:grid;grid-template-columns:1fr auto;gap:.15rem 1.5rem;padding:1.15rem 0;border-bottom:1px solid var(--border)}
.list dt{font-weight:700}
.list dd{font-weight:700;font-variant-numeric:tabular-nums;text-align:right}
.list dd.about{grid-column:1/-1;font-weight:400;text-align:left;color:var(--muted)}
.mosaic{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:clamp(.75rem,1.6vw,1.5rem);margin:0}
.mosaic figure{display:grid;gap:.7rem;align-content:start}
.mosaic figure .art{border-radius:var(--radius)}
.mosaic figure:nth-child(4n+1){grid-column:span 7}
.mosaic figure:nth-child(4n+2){grid-column:span 5}
.mosaic figure:nth-child(4n+3){grid-column:span 5}
.mosaic figure:nth-child(4n){grid-column:span 7}
.mosaic figure .art{height:clamp(14rem,34vw,31rem)}
.path{counter-reset:p;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:2rem;border-top:2px solid var(--fg)}
.path li{counter-increment:p;position:relative;padding-top:1.6rem}
.path li::before{content:"";position:absolute;top:-9px;left:0;width:16px;height:16px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 5px var(--bg)}
.path h3{margin-bottom:.35rem;font-weight:700}
.duo{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:2rem var(--gap);align-items:center;padding-left:0}
.duo .art{height:clamp(20rem,44vw,40rem);border-radius:0 calc(var(--radius)*2.5) calc(var(--radius)*2.5) 0}
.duo>div{display:grid;gap:1.4rem;justify-items:start}
.visit{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:2.5rem var(--gap);align-items:stretch}
.visit>div{display:grid;gap:1.6rem;align-content:start}
.visit figure{display:grid;grid-template-rows:1fr auto;gap:.6rem}
.visit .art{min-height:22rem;border-radius:calc(var(--radius)*1.5)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:.8rem 0;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{padding-right:1.5rem;font-weight:400;white-space:nowrap}
td{font-weight:600}
.ask{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:2.5rem var(--gap);margin-top:var(--room);padding:clamp(3rem,7vw,6.5rem) var(--gap);background:var(--surface);border-block:1px solid var(--border)}
.ask>div{display:grid;gap:1.2rem;align-content:start}
form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.25rem 1rem}
label{display:grid;gap:.4rem;font-weight:700}
label.wide,label:has(textarea),form .btn,form>p{grid-column:1/-1}
input,select,textarea{width:100%;min-width:0;min-height:3.25rem;padding:.7rem .9rem;border:1px solid color-mix(in oklab,var(--fg) 45%,var(--bg));border-radius:var(--radius);background:var(--bg);color:var(--fg);font:400 1.0625rem/1.5 var(--font)}
textarea{min-height:8rem;resize:vertical}
.qa{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,8fr);gap:2rem var(--gap)}
.qa>h2,.list h2,.visit h2,.ask h2{margin:0}
.qa details{border-bottom:1px solid var(--border)}
.qa details:first-child{border-top:2px solid var(--fg)}
.qa summary{padding:1.15rem 2rem 1.15rem 0;font-weight:700;cursor:pointer;position:relative;list-style:none}
.qa summary::-webkit-details-marker{display:none}
.qa summary::after{content:"";position:absolute;right:.3rem;top:50%;width:.6rem;height:.6rem;border:solid var(--accent);border-width:0 2.5px 2.5px 0;transform:translateY(-70%) rotate(45deg);transition:transform .2s}
.qa details[open] summary::after{transform:translateY(-20%) rotate(225deg)}
.qa details p{padding-bottom:1.3rem}
.band{display:grid;grid-template-columns:1fr auto;gap:2rem var(--gap);align-items:end;margin-top:var(--room);padding:clamp(3.5rem,8vw,7.5rem) var(--gap);background:var(--accent);color:var(--accent-on)}
.band h2{font-size:clamp(2.25rem,5.6vw,5.25rem);line-height:1.1}
.foot{display:flex;flex-wrap:wrap;gap:.6rem 2.5rem;align-items:baseline;margin-top:var(--room);padding:2.25rem var(--gap) 3rem;border-top:1px solid var(--border)}
.band+.foot,.ask+.foot{margin-top:0;border-top:0}
.foot strong{margin-right:auto;font-size:1.375rem;letter-spacing:-.03em}
@media (max-width:760px){
.top nav{display:none}
.top>:first-child{font-size:1.2rem}
.hero-stage,.hero-date .words,.hero-tall,.hero-nook,.say,.list,.duo,.visit,.ask,.qa,.band{grid-template-columns:minmax(0,1fr)}
.hero-stage p,.hero-stage .btn{margin:0 var(--gap);padding-left:0}
.hero-stage .btn{padding-left:1.7rem;justify-self:start}
.hero-cover{min-height:0;padding-top:min(48svh,24rem)}
.hero-cover .art{bottom:auto;height:calc(min(48svh,24rem) + 2rem)}
.hero-cover .words{width:calc(100% - 1.25rem)}
.hero-tall{min-height:0}
.hero-nook .words{padding-right:var(--gap)}
.hero-nook .art{height:min(92vw,52svh)}
.hero-tall .art{height:44svh;margin-left:var(--gap)}
.hero-frame{justify-items:start;text-align:left}
.works a{grid-template-columns:minmax(0,1fr) 6.5rem;gap:.1rem 1rem}
.works a>*{grid-column:1}
.works a>.art{grid-column:2;grid-row:1/span 3}
.list>:first-child{position:static}
.mosaic figure:nth-child(n){grid-column:1/-1}
.mosaic figure .art{height:62vw}
.duo{padding-right:0}
.duo>div{padding:0 var(--gap)}
.duo .art{margin-right:var(--gap);height:78vw}
.visit .art{min-height:17rem}
.band .btn,.hero-date .words>.btn{justify-self:start}
.path{gap:0;border-top:0;border-left:2px solid var(--fg);margin-left:7px}
.path li{padding:0 0 1.8rem 1.6rem}
.path li:last-child{padding-bottom:0}
.path li::before{top:.35rem;left:-9px}
.qa>h2{margin-bottom:0}
}
@media (prefers-reduced-motion:no-preference){
@keyframes kit-open{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0)}}
.hero .art>svg{animation:kit-open .9s cubic-bezier(.22,1,.36,1) both}
}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important;animation:none!important}}
`;
