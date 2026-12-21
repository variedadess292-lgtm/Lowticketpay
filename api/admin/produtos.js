
import admin from "firebase-admin";
import { Storage } from "megajs";

let megaPromise = null;

// INICIAR FIREBASE
function iniciarFirebase() {
  if (admin.apps.length) return admin.app();

  const credenciais = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  return admin.initializeApp({
    credential: admin.credential.cert(credenciais)
  });
}

// AUTENTICAR ADMINISTRADOR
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

// LIGAR AO MEGA
async function obterMega() {
  if (!process.env.MEGA_EMAIL || !process.env.MEGA_PASSWORD) {
    throw new Error("MEGA_CONFIG");
  }

  if (!megaPromise) {
    megaPromise = new Storage({
      email: process.env.MEGA_EMAIL,
      password: process.env.MEGA_PASSWORD,
      keepalive: false
    }).ready;
  }

  return megaPromise;
}

// IDENTIFICAR FORMATO DA IMAGEM
function obterMimeImagem(nome) {
  const extensao = String(nome || "")
    .split(".")
    .pop()
    .toLowerCase();

  const tipos = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif"
  };

  return tipos[extensao] || null;
}

// CARREGAR IMAGEM DO MEGA
async function carregarImagemMega(produto) {
  const nodeId = produto.imagemMegaNodeId;

  if (!nodeId) {
    throw new Error("IMAGE_ID_MISSING");
  }

  const mega = await obterMega();

  // Procurar o ficheiro pelo identificador MEGA
  const arquivo = mega.files[nodeId];

  if (!arquivo || arquivo.directory) {
    throw new Error("IMAGE_NOT_FOUND");
  }

  if (arquivo.size > 4 * 1024 * 1024) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const mime = obterMimeImagem(
    arquivo.name || produto.imagemNome
  );

  if (!mime) {
    throw new Error("IMAGE_FORMAT_INVALID");
  }

  // Descarregar o ficheiro do MEGA
  const buffer = await arquivo.downloadBuffer();

  if (!buffer || !buffer.length) {
    throw new Error("IMAGE_EMPTY");
  }

  return `data:${mime};base64,${buffer.toString("base64")}`;
}

// API PRINCIPAL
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

          imagemUrl: dados.imagemUrl || "",
          imagemNome: dados.imagemNome || "",
          imagemMegaNodeId: dados.imagemMegaNodeId || "",

          vendedorId: dados.vendedorId || "",
          vendedorEmail: dados.vendedorEmail || "",

          criadoEm:
            dados.criadoEm?.toDate?.()?.toISOString() || null,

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

    // CARREGAR IMAGEM DO MEGA
    if (acao === "imagem") {
      const { produtoId } = req.body || {};

      if (
        typeof produtoId !== "string" ||
        !produtoId.trim()
      ) {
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

      const imagem = await carregarImagemMega(produto);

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
        analisadoEm:
          admin.firestore.FieldValue.serverTimestamp(),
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
    console.error(
      "Erro na administração de produtos:",
      erro
    );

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

    if (erro.message === "MEGA_CONFIG") {
      return res.status(500).json({
        sucesso: false,
        erro: "Configuração do MEGA em falta na Vercel."
      });
    }

    if (erro.message === "IMAGE_ID_MISSING") {
      return res.status(404).json({
        sucesso: false,
        erro: "O produto não tem identificador de imagem no MEGA."
      });
    }

    if (erro.message === "IMAGE_NOT_FOUND") {
      return res.status(404).json({
        sucesso: false,
        erro: "Imagem não encontrada na conta MEGA."
      });
    }

    if (erro.message === "IMAGE_TOO_LARGE") {
      return res.status(413).json({
        sucesso: false,
        erro: "A imagem ultrapassa 4 MB."
      });
    }

    if (
      erro.message === "IMAGE_FORMAT_INVALID" ||
      erro.message === "IMAGE_EMPTY"
    ) {
      return res.status(400).json({
        sucesso: false,
        erro: "Não foi possível apresentar esta imagem."
      });
    }

    return res.status(500).json({
      sucesso: false,
      erro: "Não foi possível processar a operação."
    });
  }
}
