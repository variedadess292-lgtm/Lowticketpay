
import admin from "firebase-admin";

const PLAYBOOK_API = "https://api.playbook.com/v1";
const ORGANIZACAO = "klikpay";

function iniciarFirebase() {
  if (admin.apps.length) return admin.app();

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

async function autenticarAdministrador(req) {
  const autorizacao = req.headers.authorization;

  if (!autorizacao?.startsWith("Bearer ")) {
    throw new Error("AUTH_REQUIRED");
  }

  iniciarFirebase();

  const token = autorizacao.substring(7);

  const utilizador = await admin.auth().verifyIdToken(token, true);

  if (utilizador.admin !== true) {
    throw new Error("ADMIN_REQUIRED");
  }

  return utilizador;
}

async function obterImagem(imagemToken) {
  const token = process.env.PLAYBOOK_API_TOKEN;

  if (!token) {
    throw new Error("PLAYBOOK_CONFIG_ERROR");
  }

  const resposta = await fetch(
    `${PLAYBOOK_API}/${ORGANIZACAO}/assets/${encodeURIComponent(imagemToken)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json"
      }
    }
  );

  const resultado = await resposta.json();

  if (!resposta.ok || !resultado.data?.display_url) {
    throw new Error("IMAGE_ERROR");
  }

  return resultado.data.display_url;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      sucesso: false,
      erro: "Método não permitido."
    });
  }

  try {
    const administrador = await autenticarAdministrador(req);

    const db = admin.firestore();

    const { acao } = req.body || {};

    // LISTAR PRODUTOS PENDENTES
    if (acao === "listar") {
      const resultado = await db
        .collection("produtos")
        .where("estado", "==", "pendente")
        .limit(100)
        .get();

      const produtos = resultado.docs.map(documento => {
        const dados = documento.data();

        return {
          id: documento.id,
          nome: dados.nome || "",
          descricao: dados.descricao || "",
          categoria: dados.categoria || "",
          preco: dados.preco || 0,
          imagemToken: dados.imagemToken || "",
          imagemNome: dados.imagemNome || "",
          vendedorId: dados.vendedorId || "",
          vendedorEmail: dados.vendedorEmail || "",
          criadoEm: dados.criadoEm?.toDate?.()?.toISOString() || null,
          afiliacaoAtiva: dados.afiliacaoAtiva === true,
          comissao: dados.comissao || 0
        };
      });

      produtos.sort((a, b) =>
        (b.criadoEm || "").localeCompare(a.criadoEm || "")
      );

      return res.status(200).json({
        sucesso: true,
        produtos
      });
    }

    // CARREGAR IMAGEM PARA ANÁLISE
    if (acao === "imagem") {
      const { produtoId } = req.body || {};

      if (typeof produtoId !== "string" || !produtoId.trim()) {
        return res.status(400).json({
          sucesso: false,
          erro: "Produto inválido."
        });
      }

      const documento = await db
        .collection("produtos")
        .doc(produtoId)
        .get();

      if (!documento.exists) {
        return res.status(404).json({
          sucesso: false,
          erro: "Produto não encontrado."
        });
      }

      const produto = documento.data();

      if (!produto.imagemToken) {
        return res.status(404).json({
          sucesso: false,
          erro: "Este produto não tem imagem."
        });
      }

      const imagem = await obterImagem(produto.imagemToken);

      return res.status(200).json({
        sucesso: true,
        imagem
      });
    }

    // APROVAR, REJEITAR OU REMOVER
    if (acao === "decidir") {
      const { produtoId, decisao, motivo } = req.body || {};

      const estadosPermitidos = [
        "ativo",
        "rejeitado",
        "removido"
      ];

      if (
        typeof produtoId !== "string" ||
        !produtoId.trim() ||
        !estadosPermitidos.includes(decisao)
      ) {
        return res.status(400).json({
          sucesso: false,
          erro: "Dados de moderação inválidos."
        });
      }

      const referencia = db
        .collection("produtos")
        .doc(produtoId);

      const documento = await referencia.get();

      if (!documento.exists) {
        return res.status(404).json({
          sucesso: false,
          erro: "Produto não encontrado."
        });
      }

      const produto = documento.data();

      if (
        decisao === "removido" &&
        produto.estado !== "ativo"
      ) {
        return res.status(400).json({
          sucesso: false,
          erro: "Só podes remover produtos publicados."
        });
      }

      if (
        decisao !== "removido" &&
        produto.estado !== "pendente"
      ) {
        return res.status(400).json({
          sucesso: false,
          erro: "Este produto já foi analisado."
        });
      }

      const atualizacao = {
        estado: decisao,
        analisadoEm: admin.firestore.FieldValue.serverTimestamp(),
        analisadoPor: administrador.uid,
        administradorEmail: administrador.email || ""
      };

      if (decisao === "rejeitado") {
        atualizacao.motivoRejeicao =
          typeof motivo === "string"
            ? motivo.trim().slice(0, 500)
            : "";
      }

      if (decisao === "ativo") {
        atualizacao.publicadoEm =
          admin.firestore.FieldValue.serverTimestamp();
      }

      if (decisao === "removido") {
        atualizacao.removidoEm =
          admin.firestore.FieldValue.serverTimestamp();
      }

      await referencia.update(atualizacao);

      return res.status(200).json({
        sucesso: true,
        mensagem:
          decisao === "ativo"
            ? "Produto aprovado e publicado."
            : decisao === "rejeitado"
              ? "Produto rejeitado."
              : "Produto removido da Vitrine."
      });
    }

    return res.status(400).json({
      sucesso: false,
      erro: "Operação inválida."
    });

  } catch (erro) {
    console.error("Erro na administração de produtos:", erro);

    if (erro.message === "AUTH_REQUIRED") {
      return res.status(401).json({
        sucesso: false,
        erro: "Inicia sessão para continuar."
      });
    }

    if (erro.message === "ADMIN_REQUIRED") {
      return res.status(403).json({
        sucesso: false,
        erro: "Não tens autorização administrativa."
      });
    }

    return res.status(500).json({
      sucesso: false,
      erro: "Não foi possível processar a operação."
    });
  }
}

