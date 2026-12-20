
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      erro: "Método não permitido"
    });
  }

  try {
    const token = process.env.PLAYBOOK_API_TOKEN;

    if (!token) {
      return res.status(500).json({
        erro: "PLAYBOOK_API_TOKEN não configurado na Vercel"
      });
    }

    const resposta = await fetch(
      "https://api.playbook.com/v1/organizations",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        }
      }
    );

    const dados = await resposta.json();

    if (!resposta.ok) {
      return res.status(resposta.status).json({
        erro: "Não foi possível consultar o Playbook",
        detalhes: dados
      });
    }

    return res.status(200).json(dados);

  } catch (erro) {
    return res.status(500).json({
      erro: "Erro ao comunicar com o Playbook"
    });
  }
}

