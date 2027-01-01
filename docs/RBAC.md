# RBAC e transferência de propriedade (Issue #33)

Controle de permissões por papel no nível do servidor (guild).

## Papéis

| Papel | Descrição |
| --- | --- |
| `OWNER` | Dono do servidor (`Guild.ownerId`). Pode tudo, inclusive transferir e apagar. |
| `ADMIN` | Administra canais, membros e convites. Não transfere nem apaga o servidor. |
| `MODERATOR` | Pode editar canais e criar convites. |
| `MEMBER` | Participa sem poderes administrativos. |

`OWNER` é sempre derivado de `Guild.ownerId`; a tabela `GuildMember` guarda o papel
(`OWNER`, `ADMIN`, `MODERATOR`, `MEMBER`) e é a fonte de verdade para os demais.
`ChannelMember.role` é mantido sincronizado por compatibilidade, mas o papel oficial é o da guild.

## Permissões

| Permissão | OWNER | ADMIN | MODERATOR | MEMBER |
| --- | :---: | :---: | :---: | :---: |
| `guild:update` | ✅ | ✅ | — | — |
| `guild:delete` | ✅ | — | — | — |
| `guild:transfer_ownership` | ✅ | — | — | — |
| `channel:create` | ✅ | ✅ | — | — |
| `channel:update` | ✅ | ✅ | ✅ | — |
| `channel:delete` | ✅ | ✅ | — | — |
| `member:add` | ✅ | ✅ | — | — |
| `member:remove` | ✅ | ✅ | — | — |
| `member:role` | ✅ | ✅ | — | — |
| `invite:create` | ✅ | ✅ | ✅ | — |
| `message:delete_any` | ✅ | ✅ | — | — |

Definições em `src/app/permissions/index.ts` (`ROLE_PERMISSIONS`, `hasPermission`,
`assertGuildPermission`, `assertGuildMembership`).

## Regras de hierarquia

- Ninguém atribui `OWNER` via papel: apenas pela transferência de propriedade.
- O papel do `OWNER` não pode ser alterado por `PATCH /guilds/:id/members/:userId`.
- Não-owner só altera/remove membro de papel estritamente inferior ao seu.
- Não-owner não concede papel acima do próprio.
- Usuário não altera o próprio papel.
- O `OWNER` não pode ser removido; deve transferir a propriedade antes.
- Transferência: só o `OWNER` atual; alvo precisa existir, ser membro do servidor e ser diferente do próprio.
  Em transação atômica: `Guild.ownerId` muda para o alvo, antigo owner vira `ADMIN`, novo owner vira `OWNER`
  e recebe acesso a todos os canais do servidor.

## Endpoints

| Método | Rota | Permissão | Descrição |
| --- | --- | --- | --- |
| `GET` | `/guilds` | autenticado | Lista guilds do usuário com `role` e `permissions` do solicitante |
| `PATCH` | `/guilds/:id` | `guild:update` | Atualiza nome/descrição/ícone |
| `DELETE` | `/guilds/:id` | `guild:delete` | Apaga o servidor |
| `GET` | `/guilds/:id/members` | membro | Lista membros do servidor com papel |
| `PATCH` | `/guilds/:id/owner` | `guild:transfer_ownership` | Transfere propriedade (`{ userId }`) |
| `PATCH` | `/guilds/:id/members/:userId` | `member:role` | Altera papel (`{ role: ADMIN\|MODERATOR\|MEMBER }`) |
| `DELETE` | `/guilds/:id/members/:userId` | `member:remove` | Remove membro do servidor e dos canais |
| `PATCH` | `/channels/:id` | `channel:update` | Atualiza nome/tópico do canal |
| `DELETE` | `/channels/:id` | `channel:delete` | Remove canal |
| `POST` | `/channels/:id/members` | `member:add` | Adiciona membro ao canal (respeita hierarquia) |
| `POST` | `/guilds/:id/invites` | `invite:create` | Cria convite |
| `PATCH` | `/channels/:channelId/messages/:messageId` | autor | Edita mensagem de texto e define `editedAt` |
| `DELETE` | `/channels/:channelId/messages/:messageId` | autor ou `message:delete_any` | Apaga mensagem com soft delete (`deletedAt`/`deletedById`) |

## Eventos Socket.IO

Emitidos nas rooms `guild:{guildId}` (e `user:{userId}` na remoção):

- `guild:owner-transferred` → `{ guildId, previousOwnerId, newOwnerId, previousOwnerRole, newOwnerRole }`
- `guild:member-updated` → `{ guildId, userId, role }`
- `guild:member-removed` → `{ guildId, userId }`
- `guild:updated` → `{ id, guildId, name, description, iconUrl, guild }`
- `guild:deleted` → `{ id, guildId }`

Eventos de mensagens na room `channel:{channelId}`:

- `message:updated` → `MessageDTO` atualizado (inclui `editedAt`)
- `message:deleted` → `MessageDTO` com `deleted: true` (conteúdo/áudio ocultos)

## Migração

`prisma/migrations/20261229000000_guild_rbac` cria `GuildMember` e faz backfill:
- dono de cada guild → `OWNER`;
- membros de canais sem vínculo → maior papel encontrado (`OWNER`/`ADMIN` → `ADMIN`, `MODERATOR` → `MODERATOR`, resto `MEMBER`).
