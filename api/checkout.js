
import { db } from "./_lib/firebaseAdmin.js";
import crypto from "crypto";

const EPAY_URL = "https://checkout.epay.co.mz/api/v1/payments";
const KLIK_PAY_PERCENT = 10;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  const startedAt = Date.now();
  const timings = {};
  let orderId = null;

  try {
    const {
      productId,
      customerName,
      customerEmail,
      affiliateId
    } = req.body || {};

    if (
      typeof productId !== "string" ||
      typeof customerName !== "string" ||
      customerName.trim().length < 2
    ) {
      return res.status(400).json({
        error: "Preencha correctamente os seus dados."
      });
    }

    if (
      customerEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
    ) {
      return res.status(400).json({
        error: "E-mail inválido."
      });
    }

    if (
      affiliateId !== undefined &&
      affiliateId !== null &&
      (typeof affiliateId !== "string" || affiliateId.length > 128)
    ) {
      return res.status(400).json({
        error: "Referência de afiliado inválida."
      });
    }

    const appUrl = process.env.APP_URL;
    const secretKey = process.env.EPAY_SECRET_KEY;

    if (!appUrl || !secretKey) {
      throw new Error("Configurações de pagamento incompletas.");
    }

    // Leitura do produto
    const productReadStart = Date.now();

    const productRef = db.collection("produtos").doc(productId);
    const productSnap = await productRef.get();

    timings.productReadMs = Date.now() - productReadStart;

    if (!productSnap.exists) {
      return res.status(404).json({
        error: "Produto não encontrado."
      });
    }

    const product = productSnap.data();

    if (
      product.ativo !== true ||
      product.status === "Desactivado" ||
      product.status === "Desativado"
    ) {
      return res.status(400).json({
        error: "Este produto não está disponível."
      });
    }

    const amount = Number(product.preco);

    if (!Number.isFinite(amount) || amount <= 0 || amount > 250000) {
      return res.status(400).json({
        error: "Preço do produto inválido."
      });
    }

    if (!product.ownerId) {
      return res.status(400).json({
        error: "O produto não tem vendedor associado."
      });
    }

    let validAffiliateId = null;
    let affiliateCommissionPercent = 0;

    if (affiliateId) {
      if (affiliateId === product.ownerId) {
        return res.status(400).json({
          error: "O vendedor não pode ser afiliado do próprio produto."
        });
      }

      const affiliateSettings = product.affiliate || {};

      if (affiliateSettings.enabled !== true) {
        return res.status(400).json({
          error: "Este produto não aceita afiliados."
        });
      }

      const commission = Number(affiliateSettings.commission);

      if (
        !Number.isFinite(commission) ||
        commission < 0 ||
        commission > 90 ||
        KLIK_PAY_PERCENT + commission > 100
      ) {
        return res.status(400).json({
          error: "Comissão de afiliado inválida."
        });
      }

      // Leitura do afiliado
      const affiliateReadStart = Date.now();

      const affiliateRef = db
        .collection("usuarios")
        .doc(affiliateId);

      const affiliateSnap = await affiliateRef.get();

      timings.affiliateReadMs = Date.now() - affiliateReadStart;

      if (!affiliateSnap.exists) {
        return res.status(400).json({
          error: "Afiliado não encontrado."
        });
      }

      validAffiliateId = affiliateId;
      affiliateCommissionPercent = commission;
    }

    // Criar encomenda
    orderId = crypto.randomUUID();

    const orderRef = db
      .collection("transacoes")
      .doc(orderId);

    const orderWriteStart = Date.now();

    await orderRef.set({
      orderId,
      productId,
      productName: product.nome || "Produto KLIKPay",
      sellerId: product.ownerId,

      affiliateId: validAffiliateId,
      affiliateCommissionPercent,

      customerName: customerName.trim(),
      customerEmail: customerEmail?.trim().toLowerCase() || null,

      amount,
      currency: "MZN",

      klikCommissionPercent: KLIK_PAY_PERCENT,

      status: "pending",
      paymentStatus: "pending",
      settlementStatus: "pending",

      paymentProvider: "epay",
      createdAt: new Date()
    });

    timings.orderWriteMs = Date.now() - orderWriteStart;

    // Criar pagamento na ePay
    const epayStart = Date.now();

    const response = await fetch(EPAY_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        amount: amount.toFixed(2),
        currency: "MZN",
        description: product.nome || "Compra na KLIKPay",
        external_reference: orderId,
        customer_name: customerName.trim(),
        customer_email: customerEmail?.trim().toLowerCase() || undefined,
        return_url: `${appUrl}/pagamento.html?pedido=${encodeURIComponent(orderId)}`,
        cancel_url: `${appUrl}/pagamento.html?pedido=${encodeURIComponent(orderId)}`,
        callback_url: `${appUrl}/api/epay-webhook`
      })
    });

    timings.epayCreateRequestMs = Date.now() - epayStart;

    // Ler resposta da ePay
    const parseStart = Date.now();

    let result = {};

    try {
      result = await response.json();
    } catch {
      result = {};
    }

    timings.epayResponseParseMs = Date.now() - parseStart;

    if (!response.ok || !result.id) {
      const errorMessage =
        result.message || "Falha ao criar pagamento.";

      const failureUpdateStart = Date.now();

      await orderRef.update({
        status: "failed",
        paymentStatus: "failed",
        paymentError: errorMessage
      });

      timings.failureUpdateMs = Date.now() - failureUpdateStart;
      timings.totalMs = Date.now() - startedAt;

      console.error("[KLIKPay][checkout provider error]", {
        orderId,
        httpStatus: response.status,
        ...timings
      });

      return res.status(response.status || 502).json({
        error: result.message || "Não foi possível criar o pagamento."
      });
    }

    // Guardar dados do pagamento
    const orderUpdateStart = Date.now();

    await orderRef.update({
      epayPaymentId: result.id,
      paymentUrl: result.payment_url || null,
      paymentStatus: result.status || "pending"
    });

    timings.orderUpdateMs = Date.now() - orderUpdateStart;

    // Registar tempos no Vercel
    timings.totalMs = Date.now() - startedAt;

    console.log("[KLIKPay][checkout timing]", {
      orderId,
      httpStatus: response.status,
      ...timings
    });

    return res.status(200).json({
      success: true,
      orderId,
      paymentId: result.id,
      paymentUrl: result.payment_url || null,
      amount,
      currency: "MZN",
      productName: product.nome || "Produto KLIKPay"
    });

  } catch (error) {
    timings.totalMs = Date.now() - startedAt;

    console.error("[KLIKPay][checkout error]", {
      orderId,
      message: error.message,
      ...timings
    });

    return res.status(500).json({
      error: "Não foi possível iniciar a encomenda."
    });
  }
}
