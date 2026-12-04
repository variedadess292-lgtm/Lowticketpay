
import { db } from "./_lib/firebaseAdmin.js";
import { settlePaidOrder } from "./_lib/settlePaidOrder.js";

const EPAY_URL = "https://checkout.epay.co.mz/api/v1/payments";

async function epayRequest(url, secretKey) {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      Accept: "application/json"
    }
  });

  let result = {};

  try {
    result = await response.json();
  } catch {
    result = {};
  }

  if (!response.ok) {
    const error = new Error(
      result.message || "Não foi possível consultar a ePay."
    );

    error.status = response.status;
    throw error;
  }

  return result.data || result;
}

function moneyInCents(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    return NaN;
  }

  return Math.round(number * 100);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  try {
    const { orderId } = req.body || {};

    if (
      typeof orderId !== "string" ||
      !orderId.trim() ||
      orderId.length > 128
    ) {
      return res.status(400).json({
        error: "Identificação da encomenda inválida."
      });
    }

    const orderRef = db
      .collection("transacoes")
      .doc(orderId);

    const orderSnap = await orderRef.get();

    if (!orderSnap.exists) {
      return res.status(404).json({
        error: "Encomenda não encontrada."
      });
    }

    const order = orderSnap.data();

    // Uma encomenda já liquidada não precisa de nova consulta.
    if (order.settlementStatus === "settled") {
      return res.status(200).json({
        success: true,
        status: "paid",
        message: "Pagamento confirmado."
      });
    }

    if (
      order.status === "refunded" ||
      order.status === "cancelled"
    ) {
      return res.status(409).json({
        error: "Esta encomenda não pode ser processada."
      });
    }

    if (
      order.paymentProvider !== "epay" ||
      !order.epayPaymentId
    ) {
      return res.status(400).json({
        error: "Pagamento ePay não identificado."
      });
    }

    const secretKey = process.env.EPAY_SECRET_KEY;

    if (!secretKey) {
      throw new Error(
        "EPAY_SECRET_KEY não está configurada."
      );
    }

    const paymentId = String(order.epayPaymentId);

    // Consulta o estado real do pedido de PIN.
    const chargeStatus = await epayRequest(
      `${EPAY_URL}/${encodeURIComponent(paymentId)}/status`,
      secretKey
    );

    const status = String(
      chargeStatus.status || ""
    ).toLowerCase();

    // PAGAMENTO CONFIRMADO
    if (status === "paid") {

      // Confirma os dados do pagamento na ePay.
      const payment = await epayRequest(
        `${EPAY_URL}/${encodeURIComponent(paymentId)}`,
        secretKey
      );

      if (
        String(payment.id) !== paymentId ||
        String(payment.external_reference) !== orderId
      ) {
        throw new Error(
          "O pagamento não corresponde à encomenda."
        );
      }

      const receivedAmount = moneyInCents(
        payment.amount
      );

      const expectedAmount = moneyInCents(
        order.amount
      );

      if (
        payment.currency !== "MZN" ||
        !Number.isFinite(receivedAmount) ||
        receivedAmount !== expectedAmount
      ) {
        throw new Error(
          "O valor ou a moeda do pagamento não corresponde."
        );
      }

      // Liquidação protegida contra duplicações.
      await settlePaidOrder(orderId, {
        paid_at: payment.paid_at || null,
        payment_method:
          payment.payment_type ||
          chargeStatus.payment_type ||
          order.paymentMethod ||
          null
      });

      return res.status(200).json({
        success: true,
        status: "paid",
        message: "Pagamento confirmado."
      });
    }

    // PAGAMENTO RECUSADO OU CANCELADO
    if (
      status === "failed" ||
      status === "cancelled"
    ) {
      const rejectionMessage =
        chargeStatus.rejection_message ||
        paymentFailureMessage(status);

      await db.runTransaction(async transaction => {
        const freshOrder = await transaction.get(orderRef);

        if (!freshOrder.exists) {
          throw new Error("Encomenda não encontrada.");
        }

        const freshData = freshOrder.data();

        // Nunca substituir um pagamento já liquidado.
        if (
          freshData.settlementStatus === "settled" ||
          freshData.status === "paid"
        ) {
          return;
        }

        transaction.update(orderRef, {
          status: "failed",
          paymentStatus: "failed",
          chargeState: status,
          paymentFailureMessage: rejectionMessage,
          updatedAt: new Date()
        });
      });

      const latestOrder = await orderRef.get();

      if (
        latestOrder.data()?.settlementStatus === "settled" ||
        latestOrder.data()?.status === "paid"
      ) {
        return res.status(200).json({
          success: true,
          status: "paid",
          message: "Pagamento confirmado."
        });
      }

      return res.status(200).json({
        success: true,
        status: "failed",
        rejection_message: rejectionMessage
      });
    }

    // PAGAMENTO AINDA PENDENTE
    if (status === "pending") {
      return res.status(200).json({
        success: true,
        status: "pending",
        initiating: Boolean(chargeStatus.initiating),
        remaining_seconds:
          chargeStatus.remaining_seconds ?? null,
        polling_interval:
          chargeStatus.polling_interval || 5,
        rejection_message:
          chargeStatus.rejection_message || null
      });
    }

    console.error(
      "Estado desconhecido da ePay:",
      status
    );

    return res.status(502).json({
      error: "A ePay devolveu um estado de pagamento desconhecido."
    });

  } catch (error) {
    console.error(
      "Payment status error:",
      error.message
    );

    return res.status(
      error.status === 429 ? 429 :
      error.status === 404 ? 404 :
      500
    ).json({
      error:
        error.status === 429
          ? "Muitas consultas. Aguarda um momento."
          : "Não foi possível verificar o estado do pagamento."
    });
  }
}

function paymentFailureMessage(status) {
  if (status === "cancelled") {
    return "O pagamento foi cancelado.";
  }

  return "O pagamento não foi aprovado.";
}

