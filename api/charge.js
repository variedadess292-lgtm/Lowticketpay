
import { db } from "./_lib/firebaseAdmin.js";

const EPAY_URL = "https://checkout.epay.co.mz/api/v1/payments";

export default async function handler(req, res) {
  const startedAt = Date.now();
  const timings = {};
  let orderId = null;

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  try {
    const { orderId: receivedOrderId, method, phone } = req.body || {};
    orderId = receivedOrderId;

    if (
      typeof orderId !== "string" ||
      !["mpesa", "emola", "izi"].includes(method) ||
      typeof phone !== "string"
    ) {
      return res.status(400).json({
        error: "Dados de pagamento inválidos."
      });
    }

    const normalizedPhone = phone.replace(/[\s-]/g, "");

    if (!/^(\+258)?8[2-7]\d{7}$/.test(normalizedPhone)) {
      return res.status(400).json({
        error: "Número de telefone inválido."
      });
    }

    if (
      method === "mpesa" &&
      !/^(\+258)?8[45]\d{7}$/.test(normalizedPhone)
    ) {
      return res.status(400).json({
        error: "M-Pesa requer um número iniciado por 84 ou 85."
      });
    }

    if (
      method === "emola" &&
      !/^(\+258)?8[67]\d{7}$/.test(normalizedPhone)
    ) {
      return res.status(400).json({
        error: "e-Mola requer um número iniciado por 86 ou 87."
      });
    }

    const orderRef = db.collection("transacoes").doc(orderId);

    let stepStarted = Date.now();
    const orderSnap = await orderRef.get();
    timings.firestoreRead = Date.now() - stepStarted;

    if (!orderSnap.exists) {
      return res.status(404).json({
        error: "Encomenda não encontrada."
      });
    }

    const order = orderSnap.data();

    if (
      !order.epayPaymentId ||
      !["pending", "failed"].includes(order.status)
    ) {
      return res.status(409).json({
        error: "Esta encomenda não está disponível para pagamento."
      });
    }

    const amount = Number(order.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        error: "Valor da encomenda inválido."
      });
    }

    if (method !== "izi" && amount > 25000) {
      return res.status(400).json({
        error: "Para pagamentos acima de 25.000 MT, utilize IZI."
      });
    }

    const secretKey = process.env.EPAY_SECRET_KEY;

    if (!secretKey) {
      throw new Error("EPAY_SECRET_KEY não configurada.");
    }

    stepStarted = Date.now();

    const response = await fetch(
      `${EPAY_URL}/${encodeURIComponent(order.epayPaymentId)}/charge`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          method,
          phone: normalizedPhone,
          customer_name: order.customerName,
          customer_email: order.customerEmail || undefined
        })
      }
    );

    timings.epayResponse = Date.now() - stepStarted;

    let result = {};

    stepStarted = Date.now();

    try {
      result = await response.json();
    } catch {
      result = {};
    }

    timings.responseParsing = Date.now() - stepStarted;

    const allowedFields = [
      "id",
      "status",
      "state",
      "payment_type",
      "phone",
      "initiating",
      "remaining_seconds",
      "timeout",
      "polling_interval",
      "rejection_message",
      "message",
      "errors"
    ];

    const safeResult = Object.fromEntries(
      allowedFields
        .filter(key => key in result)
        .map(key => [key, result[key]])
    );

    if (response.ok) {
      stepStarted = Date.now();

      await orderRef.update({
        status: "pending",
        paymentStatus: result.status || "pending",
        paymentMethod: method,
        customerPhone: normalizedPhone,
        chargeState: result.state || "initiating",
        chargeRequestedAt: new Date(),
        paymentFailureMessage: null
      });

      timings.firestoreUpdate = Date.now() - stepStarted;
    }

    timings.total = Date.now() - startedAt;

    console.log("KLIKPay CHARGE TIMING", {
      orderId,
      method,
      httpStatus: response.status,
      epayStatus: result.status || null,
      epayState: result.state || null,
      timings
    });

    return res.status(response.status).json(safeResult);

  } catch (error) {
    timings.total = Date.now() - startedAt;

    console.error("KLIKPay CHARGE ERROR", {
      orderId,
      message: error.message,
      timings
    });

    return res.status(500).json({
      error: "Não foi possível iniciar a cobrança."
    });
  }
}
