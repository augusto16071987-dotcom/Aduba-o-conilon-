// netlify/functions/suporte-google.js
// Entrar no painel de suporte com a conta Google do dono.
// Variáveis no Netlify:
//   GOOGLE_CLIENT_ID  -> ID do cliente OAuth (termina em .apps.googleusercontent.com)
//   SUPORTE_EMAILS    -> e-mail(s) do Google que podem entrar, separados por vírgula
//   SUPORTE_SENHA     -> a mesma que já existe
// O crachá (token) do Google é conferido aqui no servidor: assinatura, validade,
// se foi emitido para ESTE app e se o e-mail está na lista. Só então libera o painel.
const crypto = require("crypto");
const L = require("./lib/firestore");

const CERTS = "https://www.googleapis.com/oauth2/v3/certs";
let cache = { ate: 0, chaves: [] };

async function chaveGoogle(kid) {
    const achar = () => cache.chaves.find(k => k.kid === kid);
    if (Date.now() < cache.ate && achar()) return achar();
    const r = await fetch(CERTS);
    if (!r.ok) throw new Error("certs " + r.status);
    cache = { ate: Date.now() + 60 * 60 * 1000, chaves: (await r.json()).keys || [] };
    return achar();
}
const b64json = (t) => JSON.parse(Buffer.from(t, "base64url").toString("utf8"));

// devolve os dados do token se for verdadeiro; senão devolve null
async function conferirToken(token, clientId) {
    const p = String(token || "").split(".");
    if (p.length !== 3 || token.length > 5000) return null;
    let cab, d;
    try { cab = b64json(p[0]); d = b64json(p[1]); } catch (e) { return null; }
    if (!cab || !d || cab.alg !== "RS256" || !cab.kid) return null;
    const jwk = await chaveGoogle(cab.kid);
    if (!jwk) return null;
    const ok = crypto.verify("RSA-SHA256", Buffer.from(p[0] + "." + p[1]),
        crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(p[2], "base64url"));
    if (!ok) return null;
    const agora = Math.floor(Date.now() / 1000);
    if (d.iss !== "https://accounts.google.com" && d.iss !== "accounts.google.com") return null;
    if (d.aud !== clientId) return null;
    if (!(Number(d.exp) > agora - 30)) return null;
    if (d.email_verified !== true || !d.email) return null;
    return d;
}

exports.handler = async (event) => {
    if (event.httpMethod === "OPTIONS") return L.resp(200, {});
    if (event.httpMethod !== "POST") return L.resp(405, { erro: "Use POST." });
    try {
        const b = L.parseBody(event);
        const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
        const emails = String(process.env.SUPORTE_EMAILS || "").toLowerCase().split(/[,;\s]+/).filter(Boolean);
        const senha = process.env.SUPORTE_SENHA;
        const pronto = !!(clientId && emails.length && senha);
        // a tela pergunta se o botão do Google deve aparecer (o ID do cliente é público)
        if (b.acao === "config") return L.resp(200, { ok: true, clientId: pronto ? clientId : "" });
        if (!pronto) return L.resp(500, { erro: "Login com Google ainda não configurado no servidor." });
        const d = await conferirToken(b.credencial, clientId);
        if (!d) return L.resp(401, { erro: "Não consegui confirmar a conta Google. Tente de novo." });
        if (!emails.includes(String(d.email).toLowerCase())) {
            await new Promise(r => setTimeout(r, 1000));
            return L.resp(403, { erro: "Esta conta Google não tem acesso ao suporte." });
        }
        return L.resp(200, { ok: true, senha, email: d.email });
    } catch (e) {
        console.error("suporte-google:", e);
        return L.resp(500, { erro: "Erro no servidor. Tente de novo ou use a senha." });
    }
};
