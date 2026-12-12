exports.handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
  const orderID = event.queryStringParameters.order;

  if (!orderID) return { statusCode: 400, headers, body: JSON.stringify({ valid: false, error: 'Falta orderID' }) };

  const clientId = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_SECRET;

  try {
    // 1. Obtener token de acceso de PayPal (URL REAL)
    const auth = Buffer.from(`${clientId}:${secret}`).toString('base64');
    const tokenRes = await fetch('https://api-m.paypal.com/v1/oauth2/token', {
      method: 'POST',
      headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials'
    });
    const tokenData = await tokenRes.json();

    // 2. Verificar la orden (URL REAL)
    const orderRes = await fetch(`https://api-m.paypal.com/v2/checkout/orders/${orderID}`, {
      headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
    });
    const orderData = await orderRes.json();

    // 3. Comprobar si está pagada
    const isValid = orderData.status === 'COMPLETED';
    return { statusCode: 200, headers, body: JSON.stringify({ valid: isValid }) };

  } catch (error) {
    return { statusCode: 500, headers, body: JSON.stringify({ valid: false, error: error.message }) };
  }
};