javascript
// netlify/functions/audit.js
exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers };

  let url;
  try {
    ({ url } = JSON.parse(event.body));
    new URL(url); // valida formato
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'URL inválida' }) };
  }

  const host = new URL(url).hostname.replace(/^www\./, '');
  const PAGESPEED_KEY = process.env.PAGESPEED_API_KEY; 
  const GEMINI_KEY = process.env.GEMINI_API_KEY; // <-- Nueva variable

  try {
    // 1. Llamadas en paralelo a las APIs gratuitas
    const [psiRes, obsRes] = await Promise.allSettled([
      fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&key=${PAGESPEED_KEY}`),
      fetch(`https://observatory-api.mdn.mozilla.net/api/v2/scan?host=${encodeURIComponent(host)}`, { method: 'POST' })
    ]);

    let psi = null, obs = null;
    if (psiRes.status === 'fulfilled' && psiRes.value.ok) psi = await psiRes.value.json();
    if (obsRes.status === 'fulfilled' && obsRes.value.ok) obs = await obsRes.value.json();

    // 2. Consolidar datos crudos
    const psiScore = psi?.lighthouseResult?.categories?.performance?.score;
    const psiSeo = psi?.lighthouseResult?.categories?.seo?.score;
    const obsScore = obs?.score;
    const obsGrade = obs?.grade;

    const raw = {
      url,
      performance_score: psiScore != null ? Math.round(psiScore * 100) : null,
      seo_score: psiSeo != null ? Math.round(psiSeo * 100) : null,
      observatory_score: obsScore ?? null,
      observatory_grade: obsGrade ?? null,
      observatory_tests: obs?.tests ? Object.entries(obs.tests).map(([k, v]) => ({ name: k, pass: v.pass })) : []
    };

    // 3. Llamar a la IA GRATUITA de Google (Gemini)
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

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_KEY}`;
    
    const llmRes = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.3
        }
      })
    });

    if (!llmRes.ok) throw new Error('Error del LLM');
    const llmData = await llmRes.json();
    
    // Extraer el JSON de la respuesta de Gemini
    const textResponse = llmData.candidates[0].content.parts[0].text;
    const parsed = JSON.parse(textResponse);

    return { statusCode: 200, headers, body: JSON.stringify(parsed) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'No se pudo completar la auditoría. Intenta de nuevo.' }) };
  }
};
