
import { db, verifyUser } from "./_lib/firebaseAdmin.js";

function money(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) return 0;

  return Math.round(
    (number + Number.EPSILON) * 100
  ) / 100;
}

function getDate(value) {
  if (!value) return null;

  if (typeof value.toDate === "function") {
    return value.toDate();
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : value;
  }

  if (typeof value === "number") {
    const date = new Date(value);

    return Number.isNaN(date.getTime())
      ? null
      : date;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date;
}

// Início do dia no fuso horário de Moçambique.
function getMozambiqueStartOfDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Maputo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return new Date(Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    2,
    0,
    0
  ));
}

function getFilterStart(period) {
  const today = getMozambiqueStartOfDay();
  const day = 24 * 60 * 60 * 1000;

  if (period === "today") {
    return today;
  }

  if (period === "yesterday") {
    return new Date(today.getTime() - day);
  }

  if (period === "7days") {
    return new Date(today.getTime() - 6 * day);
  }

  if (period === "30days") {
    return new Date(today.getTime() - 29 * day);
  }

  return null;
}

function isPaid(order) {
  return (
    order.paymentStatus === "paid" ||
    order.status === "paid" ||
    order.settlementStatus === "settled"
  );
}

function isFailed(order) {
  const failedStatuses = [
    "failed",
    "error",
    "rejected",
    "expired"
  ];

  const paymentStatus = String(
    order.paymentStatus || ""
  ).toLowerCase();

  const orderStatus = String(
    order.status || ""
  ).toLowerCase();

  return (
    failedStatuses.includes(paymentStatus) ||
    failedStatuses.includes(orderStatus)
  );
}

function getOrderDate(order) {
  if (isPaid(order)) {
    return (
      getDate(order.paidAt) ||
      getDate(order.createdAt)
    );
  }

  return getDate(order.createdAt);
}

function normalizeMethod(value) {
  if (!value) return "outro";

  const method = String(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");

  if (method.includes("mpesa")) {
    return "mpesa";
  }

  if (method.includes("emola")) {
    return "emola";
  }

  return "outro";
}

function getGrossAmount(order) {
  const amount = Number(order.amount);

  if (!Number.isFinite(amount) || amount < 0) {
    return 0;
  }

  return amount;
}

// Valor efetivamente creditado ao vendedor.
function getSellerAmount(order) {
  const value = order.settlement?.sellerAmount;

  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return 0;
  }

  const amount = Number(value);

  if (!Number.isFinite(amount) || amount < 0) {
    return 0;
  }

  return amount;
}

function getPaymentMethod(order) {
  return (
    order.settlement?.paymentMethod ||
    order.paymentMethod ||
    order.payment_method ||
    ""
  );
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  try {
    const user = await verifyUser(req);

    if (!user || !user.uid) {
      return res.status(401).json({
        error: "Não autorizado."
      });
    }

    // PADRÃO ALTERADO: HOJE.
    const period = String(
      req.query?.period || "today"
    );

    const allowedPeriods = [
      "today",
      "yesterday",
      "7days",
      "30days",
      "all"
    ];

    if (!allowedPeriods.includes(period)) {
      return res.status(400).json({
        error: "Período inválido."
      });
    }

    const startDate = getFilterStart(period);

    // Ontem termina no início de hoje.
    const endDate = period === "yesterday"
      ? getFilterStart("today")
      : null;

    // Consultar apenas transações do vendedor autenticado.
    const snapshot = await db
      .collection("transacoes")
      .where("sellerId", "==", user.uid)
      .get();

    const orders = snapshot.docs
      .map(doc => ({
        id: doc.id,
        ...doc.data()
      }))
      .filter(order => {
        const orderDate = getOrderDate(order);

        if (!orderDate) return false;

        if (
          startDate &&
          orderDate < startDate
        ) {
          return false;
        }

        if (
          endDate &&
          orderDate >= endDate
        ) {
          return false;
        }

        return true;
      });

    // Separação das vendas.
    const paidOrders = orders.filter(isPaid);

    const failedOrders = orders.filter(isFailed);

    // Indicadores financeiros.
    const faturamento = paidOrders.reduce(
      (total, order) => {
        return total + getGrossAmount(order);
      },
      0
    );

    const lucro = paidOrders.reduce(
      (total, order) => {
        return total + getSellerAmount(order);
      },
      0
    );

    // Indicadores de desempenho.
    const vendasRealizadas = paidOrders.length;

    const vendasFalhadas = failedOrders.length;

    const totalTentativas =
      vendasRealizadas + vendasFalhadas;

    const taxaConversao = totalTentativas > 0
      ? (vendasRealizadas / totalTentativas) * 100
      : 0;

    const ticketMedio = vendasRealizadas > 0
      ? faturamento / vendasRealizadas
      : 0;

    // Métodos de pagamento.
    const mpesaOrders = paidOrders.filter(order => {
      return normalizeMethod(
        getPaymentMethod(order)
      ) === "mpesa";
    });

    const emolaOrders = paidOrders.filter(order => {
      return normalizeMethod(
        getPaymentMethod(order)
      ) === "emola";
    });

    const totalVendasPorMetodo = vendasRealizadas;

    const mpesaPercent = totalVendasPorMetodo > 0
      ? (
          mpesaOrders.length /
          totalVendasPorMetodo
        ) * 100
      : 0;

    const emolaPercent = totalVendasPorMetodo > 0
      ? (
          emolaOrders.length /
          totalVendasPorMetodo
        ) * 100
      : 0;

    return res.status(200).json({
      success: true,

      period,

      financeiro: {
        faturamento: money(faturamento),
        lucro: money(lucro)
      },

      desempenho: {
        vendasFalhadas,
        vendasRealizadas,
        taxaConversao: money(taxaConversao),
        ticketMedio: money(ticketMedio)
      },

      meiosPagamento: {
        mpesa: {
          quantidade: mpesaOrders.length,
          desempenho: money(mpesaPercent)
        },

        emola: {
          quantidade: emolaOrders.length,
          desempenho: money(emolaPercent)
        }
      },

      atualizadoEm: new Date().toISOString()
    });

  } catch (error) {
    console.error(
      "Erro no Dashboard:",
      error
    );

    return res.status(500).json({
      error: "Não foi possível carregar os dados do Dashboard."
    });
  }
}
