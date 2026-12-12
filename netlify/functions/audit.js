// netlify/functions/audit.js
exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };

  let url;
  try {
    ({ url } = JSON.parse(event.body));
    new URL(url);
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'URL inválida' }) };
  }

  const host = new URL(url).hostname.replace(/^www\./, '');
  const PAGESPEED_KEY = process.env.PAGESPEED_API_KEY; 
  const GEMINI_KEY = process.env.GEMINI_API_KEY;

  // Aumentamos el tiempo de espera interno a 20 segundos por si Google demora
  const fetchWithTimeout = (url, options = {}) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    return fetch(url, { ...options, signal: controller.signal })
      .finally(() => clearTimeout(timeout));
  };

  try {
    const [psiRes, obsRes] = await Promise.allSettled([
      fetchWithTimeout(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&key=${PAGESPEED_KEY}`),
      fetchWithTimeout(`https://observatory-api.mdn.mozilla.net/api/v2/scan?host=${encodeURIComponent(host)}&v=3.6`, { method: 'POST' })
    ]);

    let psi = null, obs = null;
    if (psiRes.status === 'fulfilled' && psiRes.value.ok) psi = await psiRes.value.json();
    if (obsRes.status === 'fulfilled' && obsRes.value.ok) obs = await obsRes.value.json();

    const raw = {
      url,
      performance_score: psi?.lighthouseResult?.categories?.performance?.score != null ? Math.round(psi.lighthouseResult.categories.performance.score * 100) : null,
      seo_score: psi?.lighthouseResult?.categories?.seo?.score != null ? Math.round(psi.lighthouseResult.categories.seo.score * 100) : null,
      observatory_score: obs?.score ?? null,
      observatory_grade: obs?.grade ?? null,
    };

    const promptText = `
      Eres un consultor que traduce auditorías técnicas a lenguaje de negocio para founders no técnicos.
      Devuelve SOLO JSON válido con esta forma exacta:
      {
        "score": 0-100,
        "verdict": { "level": "ready|caution|high|no_publish", "label": "texto corto" },
        "summary": "2-3 frases en español claro, sin jerga",
        "categories": [{ "label": "Seguridad", "score": 0-100 }, { "label": "Rendimiento", "score": 0-100 }, { "label": "SEO", "score": 0-100 }],
        "findings": [{ "severity": "high|medium|low", "title": "titulo claro", "explanation": "por qué importa en lenguaje no técnico", "fix": "acción concreta" }]
      }
      Reglas: el score global pondera seguridad 50%, rendimiento 30%, SEO 20%. Si observatory_score es bajo, el veredicto no puede ser "ready". Si no hay datos de una categoría, usa 50 y dilo en summary.
      
      Datos del escaneo:
      ${JSON.stringify(raw, null, 2)}
    `;

    // Modelo actualizado a gemini-2.0-flash (compatible con la API v1beta)
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`;
    
    const llmRes = await fetchWithTimeout(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.3 }
      })
    });

    if (!llmRes.ok) {
      const errText = await llmRes.text();
      throw new Error(`Error de Gemini (${llmRes.status}): ${errText}`);
    }
    
    const llmData = await llmRes.json();
    const textResponse = llmData.candidates[0].content.parts[0].text;
    const parsed = JSON.parse(textResponse);

    return { statusCode: 200, headers, body: JSON.stringify(parsed) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'No se pudo completar la auditoría: ' + e.message }) };
  }
};