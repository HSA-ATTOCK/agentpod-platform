/**
 * The opening screen of the installed app (Home Screen / app icon). It only shows when Baba runs
 * as an app, once per launch: it picks up seamlessly from the phone's own launch picture
 * (public/splash, same layout), plays a short animation, then fades into the app once it has loaded.
 * In a normal browser tab it never shows.
 */

// Runs before the first paint: decides whether to show the screen, and hides it once Baba has loaded.
// While it shows (and fades), nothing underneath can take the cursor, so a tap never opens the keyboard.
const SCRIPT = `(function(){var d=document.documentElement;var app=false;try{app=matchMedia("(display-mode: standalone)").matches||navigator.standalone===true}catch(e){}if(!app)return;d.dataset.launch="show";try{if(sessionStorage.getItem("baba:launched")){d.dataset.launch="skip";return}sessionStorage.setItem("baba:launched","1")}catch(e){}var t0=Date.now();var busy=true;addEventListener("focusin",function(e){if(busy&&e.target&&e.target.blur)e.target.blur()},true);function hide(){if(d.dataset.launch==="show"){d.dataset.launch="done";setTimeout(function(){busy=false;var a=document.activeElement;if(a&&a!==document.body&&a.blur&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))a.blur()},500)}}function loaded(){setTimeout(hide,Math.max(0,1100-(Date.now()-t0)))}if(document.readyState==="complete")loaded();else addEventListener("load",loaded);setTimeout(hide,6000)})();`;

export function LaunchScreen() {
  return (
    <>
      <div id="launch-screen" aria-hidden="true">
        <div className="launch-mark">
          <span className="launch-glow" />
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2" />
            <rect x="4" y="4" width="16" height="16" rx="2" />
            <rect className="launch-core" x="8" y="8" width="8" height="8" rx="1" />
          </svg>
        </div>
        <div className="launch-name">
          Baba
          <span className="launch-bar" />
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
    </>
  );
}
