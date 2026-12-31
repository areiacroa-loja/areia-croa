# Verificação em duas etapas

O painel exige senha e TOTP de aplicativo autenticador antes de abrir dados ou cache. O primeiro acesso orienta o titular a cadastrar e confirmar seu próprio aplicativo. AAL2 permanece válido durante a sessão; não é preciso digitar outro código a cada atualização da página. Logout durante uma consulta pendente não pode reabrir o painel.

`20261231_require_mfa.sql` adiciona restrições AAL2 a todas as tabelas públicas existentes e torna as três views existentes security invoker. Preserva políticas de propriedade e o papel de serviço dos webhooks. Não altera pedidos, valores, estoque nem as fontes Yampi. Novas tabelas e funções futuras precisam da mesma revisão.

CRM exige identidade e claims validadas AAL2 nas ações humanas, mantendo seu webhook assinado separado. Os sincronizadores Meta, Shopify e Yampi exigem AAL2 ou a credencial administrativa existente para automação. A consulta Shopify continua sem permissão de corte para usuários comuns. Funções administrativas de conciliação e recebimento permanecem exclusivas do serviço. A auditoria confirmou que as RPCs SECURITY DEFINER não têm EXECUTE para anon/authenticated.

O cadastro público foi desabilitado no Supabase; havia um único usuário confirmado, sem TOTP cadastrado. O suporte TOTP já estava habilitado. Nenhuma senha foi redefinida e nenhum fator existente foi removido.

Validação local: 108 testes Node e 10 cenários PostgreSQL, incluindo AAL1/anon bloqueados, AAL2 autorizado, escrita, views, regras de propriedade, migração reaplicável e papel de serviço preservado. A validação final do cadastro/login real depende do titular cadastrar o autenticador.

## Recuperação

Guarde o autenticador em local seguro, com recuperação/backup no aplicativo escolhido. Se perder acesso, um administrador autorizado deve verificar sua identidade e usar o gerenciamento oficial de fatores do Supabase. O painel não oferece remoção automática de MFA nem redefinição silenciosa de senha. O código e as políticas anteriores foram guardados localmente antes da alteração.

## Implantação

Publicar os arquivos de frontend; implantar as cinco funções atualizadas e aplicar a migração na mesma janela. Verificar as políticas reais e o acesso direto sob os papéis anon/authenticated/service_role em transação revertida. O titular completa o cadastro no próprio celular; não enviar chave TOTP ou código por chat. A implantação não muda a integração de vendas, estoque ou carrinhos da Yampi.
