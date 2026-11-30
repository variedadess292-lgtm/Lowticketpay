
import {
    db,
    verifyUser,
    default as firebaseAdmin
} from "./_lib/firebaseAdmin.js";

const TAXA_LEVANTAMENTO = 5;
const VALOR_MINIMO = 100;

function arredondar(valor) {
    return Math.round((valor + Number.EPSILON) * 100) / 100;
}

function responder(res, status, dados) {
    return res.status(status).json(dados);
}

export default async function handler(req, res) {

    res.setHeader("Cache-Control", "no-store");

    if (req.method !== "POST") {
        return responder(res, 405, {
            sucesso: false,
            mensagem: "Método não permitido."
        });
    }

    try {
        // 1. AUTENTICAR UTILIZADOR
        const utilizador = await verifyUser(req);
        const uid = utilizador.uid;

        // 2. VALIDAR DADOS
        const {
            valor,
            metodo,
            numero,
            requestId
        } = req.body || {};

        const valorSolicitado = Number(valor);

        if (
            !Number.isFinite(valorSolicitado) ||
            valorSolicitado < VALOR_MINIMO ||
            arredondar(valorSolicitado) !== valorSolicitado
        ) {
            return responder(res, 400, {
                sucesso: false,
                mensagem: "O valor mínimo é 100 MT. Usa no máximo duas casas decimais."
            });
        }

        if (!["M-Pesa", "e-Mola"].includes(metodo)) {
            return responder(res, 400, {
                sucesso: false,
                mensagem: "Método de pagamento inválido."
            });
        }

        const telefone = String(numero || "").replace(/\s+/g, "");

        if (!/^8[2-7]\d{7}$/.test(telefone)) {
            return responder(res, 400, {
                sucesso: false,
                mensagem: "Introduz um número moçambicano válido."
            });
        }

        // Identificador para impedir pedidos duplicados
        if (
            typeof requestId !== "string" ||
            !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)
        ) {
            return responder(res, 400, {
                sucesso: false,
                mensagem: "Identificador do pedido inválido."
            });
        }

        // 3. CALCULAR TAXA E VALOR LÍQUIDO
        const taxa = arredondar(
            valorSolicitado * TAXA_LEVANTAMENTO / 100
        );

        const valorLiquido = arredondar(
            valorSolicitado - taxa
        );

        // 4. REFERÊNCIAS FIRESTORE
        const carteiraRef = db
            .collection("carteiras")
            .doc(uid);

        const levantamentoRef = db
            .collection("levantamentos")
            .doc(requestId);

        let resultado;

        // 5. RESERVAR SALDO E REGISTAR PEDIDO
        await db.runTransaction(async (transaction) => {

            const pedidoSnap = await transaction.get(
                levantamentoRef
            );

            // Pedido já processado: não descontar novamente
            if (pedidoSnap.exists) {

                const pedidoAnterior = pedidoSnap.data();

                if (pedidoAnterior.userId !== uid) {
                    const error = new Error(
                        "Identificador já utilizado."
                    );
                    error.status = 409;
                    throw error;
                }

                resultado = {
                    duplicado: true,
                    id: levantamentoRef.id,
                    valor: pedidoAnterior.valor,
                    taxa: pedidoAnterior.taxa,
                    valorLiquido: pedidoAnterior.valorLiquido,
                    status: pedidoAnterior.status
                };

                return;
            }

            const carteiraSnap = await transaction.get(
                carteiraRef
            );

            if (!carteiraSnap.exists) {
                const error = new Error(
                    "Carteira não encontrada."
                );
                error.status = 404;
                throw error;
            }

            const carteira = carteiraSnap.data();

            const saldoDisponivel = arredondar(
                Number(carteira.saldoDisponivel) || 0
            );

            if (saldoDisponivel < valorSolicitado) {
                const error = new Error(
                    "Saldo disponível insuficiente."
                );
                error.status = 400;
                throw error;
            }

            const novoSaldo = arredondar(
                saldoDisponivel - valorSolicitado
            );

            const agora = firebaseAdmin.firestore.FieldValue
                .serverTimestamp();

            // Debitar o valor solicitado da carteira
            transaction.update(carteiraRef, {
                saldoDisponivel: novoSaldo,
                updatedAt: agora
            });

            // Criar pedido de levantamento
            transaction.create(levantamentoRef, {
                userId: uid,

                valor: valorSolicitado,
                taxaPercentual: TAXA_LEVANTAMENTO,
                taxa: taxa,
                valorLiquido: valorLiquido,

                metodo: metodo,
                numero: telefone,

                status: "pendente",

                moeda: "MZN",
                createdAt: agora,
                updatedAt: agora
            });

            resultado = {
                duplicado: false,
                id: levantamentoRef.id,
                valor: valorSolicitado,
                taxa: taxa,
                valorLiquido: valorLiquido,
                saldoDisponivel: novoSaldo,
                status: "pendente"
            };
        });

        // 6. RESPOSTA
        return responder(res, 200, {
            sucesso: true,
            mensagem: resultado.duplicado
                ? "Este pedido já tinha sido registado."
                : "Pedido de levantamento registado com sucesso.",
            levantamento: resultado
        });

    } catch (error) {

        console.error(
            "Erro na API de levantamento:",
            error
        );

        return responder(
            res,
            error.status || 500,
            {
                sucesso: false,
                mensagem: error.status
                    ? error.message
                    : "Não foi possível processar o levantamento."
            }
        );
    }
}
