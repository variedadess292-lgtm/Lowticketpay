
import { db } from "./_lib/firebaseAdmin.js";
import { settlePaidOrder } from "./_lib/settlePaidOrder.js";

const EPAY_URL = "https://checkout.epay.co.mz/api/v1/payments";

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export default async function handler(req, res) {
  const startedAt = Date.now();
  const timings = {};
  let orderId = null;

  try {
    if (req.method !== "POST") {
      return res.status(405).json({
        error: "Método não permitido."
      });
    }

    const body = req.body || {};
    orderId = body.orderId;

    if (
      typeof orderId !== "string" ||
      !orderId.trim() ||
      orderId.length > 100
    ) {
      return res.status(400).json({
        error: "Encomenda inválida."
      });
    }

    const secretKey = process.env.EPAY_SECRET_KEY;

    if (!secretKey) {
      throw new Error("EPAY_SECRET_KEY não configurada.");
    }

    const orderRef = db
      .collection("transacoes")
      .doc(orderId);

    // Ler encomenda
    const readStart = Date.now();
    const orderSnap = await orderRef.get();
    timings.firestoreReadMs = Date.now() - readStart;

    if (!orderSnap.exists) {
      return res.status(404).json({
        error: "Encomenda não encontrada."
      });
    }

    const order = orderSnap.data();

    if (
      order.status === "paid" &&
      order.settlementStatus === "settled"
    ) {
      return res.status(200).json({
        status: "paid",
        message: "Pagamento confirmado."
      });
    }

    if (!order.epayPaymentId) {
      return res.status(409).json({
        error: "Pagamento não iniciado."
      });
    }

    if (["refunded", "cancelled"].includes(order.status)) {
      return res.status(409).json({
        error: "Esta encomenda não pode ser confirmada."
      });
    }

    const headers = {
      Authorization: `Bearer ${secretKey}`,
      Accept: "application/json"
    };

    // Consultar estado na ePay
    const statusStart = Date.now();

    const statusResponse = await fetch(
      `${EPAY_URL}/${encodeURIComponent(order.epayPaymentId)}/status`,
      { headers }
    );

    timings.epayStatusRequestMs =
      Date.now() - statusStart;

    const parseStart = Date.now();
    const statusData = await readJson(statusResponse);

    timings.statusParseMs = Date.now() - parseStart;

    if (!statusResponse.ok) {
      timings.totalMs = Date.now() - startedAt;

      console.log("[KLIKPay][payment-status error]", {
        orderId,
        httpStatus: statusResponse.status,
        ...timings
      });

      return res.status(statusResponse.status).json({
        error: statusData.message ||
          "Não foi possível consultar o pagamento."
      });
    }

    // Campos de estado que queremos observar
    const providerState = {
      status: statusData.status ?? null,
      state: statusData.state ?? null,
      initiating: statusData.initiating ?? null,
      remaining_seconds:
        statusData.remaining_seconds ?? null,
      timeout: statusData.timeout ?? null,
      polling_interval:
        statusData.polling_interval ?? null,
      rejection_message:
        statusData.rejection_message ?? null,
      message: statusData.message ?? null
    };

    // Pagamento confirmado
    if (statusData.status === "paid") {
      const paymentStart = Date.now();

      const paymentResponse = await fetch(
        `${EPAY_URL}/${encodeURIComponent(order.epayPaymentId)}`,
        { headers }
      );

      timings.epayPaymentRequestMs =
        Date.now() - paymentStart;

      const paymentData = await readJson(paymentResponse);

      if (!paymentResponse.ok) {
        return res.status(502).json({
          error: "Não foi possível validar os dados do pagamento."
        });
      }

      const expectedAmount = Math.round(
        Number(order.amount) * 100
      );

      const receivedAmount = Math.round(
        Number(paymentData.amount) * 100
      );

      if (
        paymentData.id !== order.epayPaymentId ||
        paymentData.external_reference !== orderId ||
        paymentData.currency !== "MZN" ||
        paymentData.status !== "paid" ||
        !Number.isFinite(expectedAmount) ||
        !Number.isFinite(receivedAmount) ||
        receivedAmount !== expectedAmount
      ) {
        console.error(
          "Divergência na validação do pagamento:",
          orderId
        );

        return res.status(409).json({
          error: "Os dados do pagamento não correspondem à encomenda."
        });
      }

      const settlementStart = Date.now();

      await settlePaidOrder(orderId, {
        paid_at: paymentData.paid_at || null,
        payment_method:
          paymentData.payment_method ||
          paymentData.payment_type ||
          null
      });

      timings.settlementMs =
        Date.now() - settlementStart;

      timings.totalMs = Date.now() - startedAt;

      console.log("[KLIKPay][payment-status]", {
        orderId,
        providerState,
        result: "paid",
        ...timings
      });

      return res.status(200).json({
        status: "paid",
        message: "Pagamento confirmado."
      });
    }

    // Pagamento recusado
    if (statusData.status === "failed") {
      const updateStart = Date.now();

      await db.runTransaction(async transaction => {
        const freshSnap = await transaction.get(orderRef);

        if (!freshSnap.exists) return;

        const freshOrder = freshSnap.data();

        if (
          freshOrder.status !== "paid" &&
          freshOrder.settlementStatus !== "settled"
        ) {
          transaction.update(orderRef, {
            paymentStatus: "failed",
            paymentFailureMessage:
              statusData.rejection_message || null,
            updatedAt: new Date()
          });
        }
      });

      timings.firestoreFailureUpdateMs =
        Date.now() - updateStart;
    }

    timings.totalMs = Date.now() - startedAt;

    console.log("[KLIKPay][payment-status]", {
      orderId,
      providerState,
      ...timings
    });

    // Devolver estado real da ePay
    return res.status(200).json({
      status: statusData.status,
      state: statusData.state ?? null,
      initiating: statusData.initiating || false,
      remaining_seconds:
        statusData.remaining_seconds ?? 0,
      timeout: statusData.timeout ?? null,
      polling_interval:
        statusData.polling_interval || 5,
      rejection_message:
        statusData.rejection_message || null,
      message: statusData.message || null
    });

  } catch (error) {
    timings.totalMs = Date.now() - startedAt;

    console.error("[KLIKPay][payment-status error]", {
      orderId,
      message: error.message,
      ...timings
    });

    return res.status(500).json({
      error: "Não foi possível verificar o pagamento."
    });
  }
}
