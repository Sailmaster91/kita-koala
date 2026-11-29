/// Función serverless de Vercel: recibe el formulario de contacto y envía el correo.
// Variables de entorno (se configuran en Vercel → Settings → Environment Variables):
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS   (obligatorias)
//   MAIL_TO                                      (opcional; por defecto SMTP_USER)
import nodemailer from "nodemailer";

// Límite de peticiones por IP (en memoria: es un freno básico, no infalible,
// porque cada instancia serverless tiene su propia memoria).
const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 5;
const hits = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > MAX_REQUESTS;
}

const clean = (value, max) =>
  String(value ?? "")
    .replace(/[\r\n]+/g, " ") // evita inyección de cabeceras
    .trim()
    .slice(0, max);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Méthode non autorisée" });
  }

  // Solo se acepta desde la propia web: el Origin debe coincidir con el host
  // que sirve esta función (koalakids.ch, kita-koala.vercel.app, previews...).
  const origin = req.headers.origin;
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      /* origen mal formado: se rechaza abajo */
    }
    if (originHost !== req.headers.host) {
      return res
        .status(403)
        .json({ ok: false, error: "Origine non autorisée" });
    }
  }

  const ip = String(req.headers["x-forwarded-for"] || "unknown")
    .split(",")[0]
    .trim();
  if (isRateLimited(ip)) {
    return res
      .status(429)
      .json({ ok: false, error: "Trop de demandes, réessayez plus tard" });
  }

  const body = req.body || {};

  // Honeypot: un humano no ve este campo; un bot sí lo rellena.
  if (body.website) {
    return res.status(200).json({ ok: true });
  }

  const parent = clean(body.parent, 100);
  const email = clean(body.email, 254);
  const phone = clean(body.phone, 30);
  const message = String(body.message ?? "")
    .trim()
    .slice(0, 2000);

  if (!parent || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: "Données invalides" });
  }

  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_TO } = process.env;
  if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASS) {
    console.error(
      "Configuración SMTP incompleta (faltan variables de entorno)",
    );
    return res
      .status(500)
      .json({ ok: false, error: "Envoi impossible", code: "CONFIG" });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT),
      secure: Number(SMTP_PORT) === 465, // 465 = SSL directo; 587 = STARTTLS
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    await transporter.sendMail({
      from: `"Kita Koala Formulaire" <${SMTP_USER}>`,
      to: MAIL_TO || SMTP_USER,
      replyTo: email,
      subject: "Nouvelle demande d’information",
      text: [
        `Parent: ${parent}`,
        `Email: ${email}`,
        `Téléphone: ${phone || "—"}`,
        "",
        `Message:\n${message || "—"}`,
      ].join("\n"),
    });

    return res.status(200).json({ ok: true, message: "Message envoyé ✅" });
  } catch (error) {
    // El detalle va a los logs de Vercel; al cliente solo un mensaje genérico.
    console.error("Erreur SMTP:", error.code, error.message);
    return res
      .status(500)
      .json({
        ok: false,
        error: "Envoi impossible",
        code: error.code || "UNKNOWN",
      });
  }
}
