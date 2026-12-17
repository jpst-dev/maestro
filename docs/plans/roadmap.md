# Maestro e ME.Maestro | Roadmap de produto

Proposta de 17/12/2026, baseada no resumo da v0.1.5 e no checkout local v0.1.4. As versões indicam ordem de investimento. O piloto orientará a revisão das prioridades.

O objetivo é acompanhar uma demanda desde a análise até a entrega ao QA, mantendo o desenvolvedor no controle das decisões. Preservar o CLI real, worktrees isoladas, identificação visual por projeto, leveza no Windows e uma base comum para as duas edições.

## 0.2 | Confiabilidade e piloto

[Plano de implementação](2026-12-17-v0.2-reliability.md)

| Prioridade | Entrega | Esforço |
|---|---|---|
| P0 | Limitar correções automáticas e permitir pausa | Baixo a médio |
| P0 | Verificar envio ao terminal e recuperar falhas | Médio |
| P0 | Validar a revisão dos builds antes de agir | Médio |
| P0 | Exercitar instalação, atualização e fluxo real no Windows corporativo | Médio |
| P0 | Revisar segurança e distribuição das duas edições | Médio a alto |
| P1 | Central de diagnóstico e relatório de feedback revisável | Médio |
| P1 | Medir desempenho com 3, 8, 15 e 25 sessões | Médio |
| P1 | Testar compatibilidade com versões do Claude Code | Médio |

## 0.3 | Produtividade individual

[Desenho e perfis de agentes](2026-12-17-v0.3-product.md) · [Plano de implementação em seis etapas](2026-12-17-v0.3-productivity.md)

A proposta amplia “Precisa de você” e começa com quatro perfis editáveis. O limite de simultaneidade segue no backlog para avaliação após os seis itens priorizados.

| Entrega | Primeira experiência | Esforço |
|---|---|---|
| Central de comando | Ver decisões pendentes, entregas e atividade recente | Médio |
| Conflitos entre agentes | Comparar arquivos alterados em worktrees do mesmo repositório, incluindo commits | Médio |
| Perfis de agentes | Reutilizar modelo, esforço, permissões e instruções por função | Baixo a médio |
| Histórico unificado | Consultar eventos de sessão, Git, CI e tracker por tarefa | Médio |
| Resumo de retomada | Ver mudanças e pendências desde a última visita | Médio |
| Daily | Revisar e copiar resumo do histórico | Baixo a médio |
| Simultaneidade | Enfileirar novas tarefas ao atingir o limite escolhido | Médio |

## 0.4 | Orquestração

Dar identidade persistente à tarefa antes de associar várias sessões e entregas. Começar com dependências manuais e notificação de desbloqueio.

| Entrega | Critério de valor | Esforço |
|---|---|---|
| Dependências e fila | Liberar trabalho quando a condição acordada acontecer | Alto |
| Revisão independente | Revisar diff e critérios de aceite em contexto separado, com rodadas limitadas | Médio |
| Múltiplos repositórios | Acompanhar todos os MRs e builds de uma demanda | Alto |
| Checklist de entrega | Distinguir evidência de CI, relato do agente e confirmação humana | Médio |
| Coordenador de PDD | Consolidar bloqueios e progresso das histórias filhas | Alto |

## 0.5 | Equipes do ME

Compartilhar configurações e perfis sem credenciais. Analisar demandas e dependências antes da implementação. Consolidar PDDs, padronizar evidências e gerar pacotes para QA com cenários, ambiente, builds e links para revisão humana. Avaliar gestão de versões por canal e integrações pedidas pelos times.

## Como decidir o próximo investimento

Convidar de três a cinco pessoas por duas semanas. Na primeira, observar instalação, criação de worktree, quadro, GitLab e ME.PRO. Na segunda, observar sessões paralelas, retomada, CI, review e QA. Registrar contagens e denominadores, inclusive intervenções de suporte.

Metas iniciais sugeridas para o piloto

- Primeira tarefa em menos de 15 minutos.
- Mais de 95% de sucesso tanto na criação de worktrees quanto na retomada de sessões.
- Zero perda de alterações e zero ação automática inesperada. Interromper a automação afetada se houver incidente.
- Pelo menos quatro de cinco participantes interessados em continuar, se houver cinco. Registrar também a resposta à pergunta “Do que sentiria falta se voltasse a trabalhar sem o Maestro?”.

Adiar IDE completa, servidor central obrigatório, suporte amplo a outros agentes e automações visuais até haver demanda concreta. Rever o roadmap ao encerrar o piloto.
