
import admin, { db, verifyUser } from "../_lib/firebaseAdmin.js";

const FieldValue = admin.firestore.FieldValue;

export default async function handler(req, res) {
    try {
        // AUTENTICAÇÃO
        const utilizador = await verifyUser(req);

        // VERIFICAR SE É O ADMINISTRADOR
        const adminUID = process.env.ADMIN_UID;

        if (!adminUID || utilizador.uid !== adminUID) {
            return res.status(403).json({
                success: false,
                message: "Acesso não autorizado."
            });
        }

        // LISTAR LEVANTAMENTOS PENDENTES
        if (req.method === "GET") {
            const snapshot = await db
                .collection("levantamentos")
                .where("status", "==", "pendente")
                .limit(100)
                .get();

            const levantamentos = snapshot.docs.map(doc => {
                const dados = doc.data();

                return {
                    id: doc.id,
                    ...dados,
                    createdAt: dados.createdAt?.toDate
                        ? dados.createdAt.toDate().toISOString()
                        : null
                };
            });

            levantamentos.sort((a, b) => {
                return new Date(b.createdAt || 0) -
                    new Date(a.createdAt || 0);
            });

            return res.status(200).json({
                success: true,
                total: levantamentos.length,
                levantamentos
            });
        }

        // PROCESSAR PEDIDO
        if (req.method === "POST") {
            const { withdrawalId, action } = req.body || {};

            if (
                typeof withdrawalId !== "string" ||
                !withdrawalId.trim() ||
                !["pagar", "rejeitar"].includes(action)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Dados inválidos."
                });
            }

            const withdrawalRef = db
                .collection("levantamentos")
                .doc(withdrawalId);

            const resultado = await db.runTransaction(async transaction => {
                const withdrawalSnap = await transaction.get(withdrawalRef);

                if (!withdrawalSnap.exists) {
                    throw Object.assign(
                        new Error("Pedido não encontrado."),
                        { status: 404 }
                    );
                }

                const levantamento = withdrawalSnap.data();

                if (levantamento.status !== "pendente") {
                    throw Object.assign(
                        new Error("Este pedido já foi processado."),
                        { status: 409 }
                    );
                }

                const userId = levantamento.userId;
                const valor = Number(levantamento.valor);

                if (
                    typeof userId !== "string" ||
                    !Number.isFinite(valor) ||
                    valor <= 0
                ) {
                    throw Object.assign(
                        new Error("Dados do levantamento inválidos."),
                        { status: 400 }
                    );
                }

                const carteiraRef = db
                    .collection("carteiras")
                    .doc(userId);

                const carteiraSnap = await transaction.get(carteiraRef);

                if (!carteiraSnap.exists) {
                    throw Object.assign(
                        new Error("Carteira do utilizador não encontrada."),
                        { status: 409 }
                    );
                }

                if (action === "pagar") {
                    transaction.update(carteiraRef, {
                        totalLevantado: FieldValue.increment(valor),
                        updatedAt: FieldValue.serverTimestamp()
                    });

                    transaction.update(withdrawalRef, {
                        status: "pago",
                        processedAt: FieldValue.serverTimestamp(),
                        processedBy: utilizador.uid,
                        updatedAt: FieldValue.serverTimestamp()
                    });

                    return {
                        status: "pago",
                        message: "Levantamento marcado como pago."
                    };
                }

                // REJEITAR E DEVOLVER O VALOR RESERVADO
                transaction.update(carteiraRef, {
                    saldoDisponivel: FieldValue.increment(valor),
                    updatedAt: FieldValue.serverTimestamp()
                });

                transaction.update(withdrawalRef, {
                    status: "rejeitado",
                    processedAt: FieldValue.serverTimestamp(),
                    processedBy: utilizador.uid,
                    updatedAt: FieldValue.serverTimestamp()
                });

                return {
                    status: "rejeitado",
                    message: "Levantamento rejeitado. Saldo devolvido."
                };
            });

            return res.status(200).json({
                success: true,
                ...resultado
            });
        }

        res.setHeader("Allow", ["GET", "POST"]);

        return res.status(405).json({
            success: false,
            message: "Método não permitido."
        });

    } catch (error) {
        console.error("Erro na administração dos levantamentos:", error);

        return res.status(error.status || 500).json({
            success: false,
            message: error.status
                ? error.message
                : "Erro interno do servidor."
        });
    }
}

