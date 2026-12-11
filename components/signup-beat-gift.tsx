"use client";

import { STUDIO_LOGO_URL } from "@/lib/brand";

export function SignupBeatGift({ amount, onContinue }: { amount: number; onContinue: () => void }) {
  return (
    <main className="ap-gift" aria-labelledby="ap-gift-title">
      <style>{css}</style>
      <header className="ap-gift-header">
        <img src={STUDIO_LOGO_URL} alt="" width={25} height={25} />
        <span>AP Studio</span>
      </header>

      <section className="ap-gift-content">
        <div className="ap-gift-visual" aria-hidden>
          <div className="ap-gift-bubble">{amount} credits</div>
          <span className="ap-gift-spark one">✦</span>
          <span className="ap-gift-spark two">✦</span>
          <div className="ap-gift-pile">
            {[0, 1, 2].map((pile) => (
              <div className={`ap-gift-stack stack-${pile}`} key={pile}>
                {Array.from({ length: pile === 1 ? 6 : 4 }, (_, i) => <i key={i} style={{ bottom: i * 12 }} />)}
              </div>
            ))}
            <div className="ap-gift-coin coin-left"><b>ϟ</b></div>
            <div className="ap-gift-coin coin-center"><b>ϟ</b></div>
            <div className="ap-gift-coin coin-right"><b>ϟ</b></div>
          </div>
        </div>

        <div className="ap-gift-copy">
          <p className="ap-gift-kicker">WELCOME TO AP</p>
          <h1 id="ap-gift-title">Congrats!</h1>
          <h2>Your <span>first beat</span> is on us!</h2>
          <p className="ap-gift-balance">+{amount} credits in your balance.</p>
          <p className="ap-gift-note">Enough for one AI beat generation.</p>
        </div>
      </section>

      <footer className="ap-gift-footer">
        <button type="button" onClick={onContinue} autoFocus>
          Let’s make a beat <span aria-hidden>→</span>
        </button>
        <p>Your gift has been added to your AP wallet.</p>
      </footer>
    </main>
  );
}

const css = `
.ap-gift{position:fixed;inset:0;z-index:200;min-height:100dvh;overflow:auto;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;padding:calc(20px + env(safe-area-inset-top)) 22px calc(20px + env(safe-area-inset-bottom));color:#F5F3ED;background:radial-gradient(ellipse 75% 36% at 50% 100%,rgba(200,245,66,.10),transparent 70%),radial-gradient(ellipse 65% 30% at 50% 22%,rgba(255,193,64,.08),transparent 70%),#09090C;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.ap-gift-header{display:flex;align-items:center;gap:9px;font-size:14px;font-weight:650;letter-spacing:-.01em}.ap-gift-header img{border-radius:8px}
.ap-gift-content{width:100%;max-width:430px;flex:1;display:flex;flex-direction:column;justify-content:center}
.ap-gift-visual{position:relative;width:100%;height:238px;margin:8px 0 12px}
.ap-gift-bubble{position:absolute;z-index:8;top:5px;left:50%;transform:translateX(-62%) rotate(-3deg);padding:11px 20px;border-radius:18px 18px 18px 5px;background:#F7F5EF;color:#26231C;font-size:25px;font-weight:800;letter-spacing:-.04em;box-shadow:0 10px 30px rgba(0,0,0,.3)}
.ap-gift-pile{position:absolute;left:50%;bottom:4px;width:290px;height:174px;transform:translateX(-50%)}
.ap-gift-stack{position:absolute;bottom:25px;width:76px;height:110px}.ap-gift-stack.stack-0{left:35px}.ap-gift-stack.stack-1{left:108px;z-index:2}.ap-gift-stack.stack-2{right:28px;bottom:20px}
.ap-gift-stack i{position:absolute;left:0;width:76px;height:30px;border-radius:50%;background:linear-gradient(180deg,#FFE98A 0%,#F8C642 42%,#D68B12 75%,#9E5907 100%);border:2px solid #FFDC64;box-shadow:inset 0 -6px 0 rgba(164,91,4,.48),0 4px 5px rgba(0,0,0,.24)}
.ap-gift-coin{position:absolute;z-index:5;width:78px;height:78px;border-radius:50%;display:grid;place-items:center;background:radial-gradient(circle at 35% 26%,#FFF5AE 0 7%,#FFE270 22%,#F6BE35 58%,#D78A12 82%,#A65D06 100%);border:4px solid #FFE273;box-shadow:inset 0 0 0 3px rgba(188,108,7,.38),inset 0 -8px 10px rgba(158,83,0,.24),0 9px 0 #A96008,0 17px 24px rgba(0,0,0,.4);color:#D88C14;text-shadow:0 2px 0 #FFE58A}
.ap-gift-coin b{font-family:Georgia,serif;font-size:50px;line-height:1;transform:skew(-7deg)}.ap-gift-coin.coin-left{left:23px;bottom:1px;transform:rotate(-20deg) scale(.86)}.ap-gift-coin.coin-center{left:105px;bottom:0;transform:rotate(8deg);z-index:6}.ap-gift-coin.coin-right{right:17px;bottom:4px;transform:rotate(24deg) scale(.88)}
.ap-gift-spark{position:absolute;color:#FFE484;text-shadow:0 0 18px rgba(255,211,90,.4);animation:apGiftTwinkle 2.4s ease-in-out infinite}.ap-gift-spark.one{right:12%;top:70px;font-size:35px}.ap-gift-spark.two{left:12%;top:116px;font-size:23px;animation-delay:.8s}
.ap-gift-copy{text-align:center}.ap-gift-kicker{margin:0 0 12px;color:#C8F542;font-size:10px;font-weight:750;letter-spacing:.18em}.ap-gift-copy h1{margin:0;font-size:42px;line-height:1.05;font-weight:780;letter-spacing:-.045em}.ap-gift-copy h2{margin:12px 0 0;font-size:29px;line-height:1.16;font-weight:650;letter-spacing:-.04em}.ap-gift-copy h2 span{color:#C8F542}.ap-gift-balance{margin:20px 0 0;color:#F5F3ED;font-size:19px;letter-spacing:-.02em}.ap-gift-note{margin:8px 0 0;color:#9C99A3;font-size:13px}
.ap-gift-footer{width:100%;max-width:430px;padding-top:26px;text-align:center}.ap-gift-footer button{width:100%;min-height:58px;border:0;border-radius:18px;padding:16px 20px;display:flex;align-items:center;justify-content:center;gap:10px;background:#C8F542;color:#151A08;font:750 16px inherit;cursor:pointer;box-shadow:0 12px 34px rgba(200,245,66,.18);transition:transform .15s,box-shadow .15s}.ap-gift-footer button:hover{transform:translateY(-1px);box-shadow:0 16px 40px rgba(200,245,66,.25)}.ap-gift-footer button:focus-visible{outline:3px solid rgba(200,245,66,.35);outline-offset:4px}.ap-gift-footer button span{font-size:22px;line-height:1}.ap-gift-footer p{margin:13px 0 0;color:#77747E;font-size:11px}
@keyframes apGiftTwinkle{0%,100%{opacity:.55;transform:scale(.85) rotate(0)}50%{opacity:1;transform:scale(1.08) rotate(12deg)}}
@media(max-height:720px){.ap-gift-visual{height:200px;transform:scale(.86);margin:-4px 0}.ap-gift-copy h1{font-size:36px}.ap-gift-copy h2{font-size:26px}.ap-gift-balance{margin-top:14px}.ap-gift-footer{padding-top:18px}}
@media(min-width:700px){.ap-gift-content{justify-content:center}.ap-gift-visual{height:260px}.ap-gift-copy h1{font-size:48px}.ap-gift-copy h2{font-size:34px}}
@media(prefers-reduced-motion:reduce){.ap-gift-spark{animation:none}.ap-gift-footer button{transition:none}}
`;
