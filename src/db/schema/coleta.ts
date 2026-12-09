import { pgTable, uuid, text, integer, date, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { tenants } from "./tenants";
import { users } from "./users";
import { uploads } from "./uploads";

/**
 * Coleta automática do relatório Operacional8 (ADR-026, migration 0048).
 *
 * `ingest_tokens` guarda só o SHA-256 do token do coletor; o usuário dono vira o `uploaded_by`
 * dos uploads que ele envia. Sem policy de RLS: só a rota (service role) lê.
 *
 * `coletor_execucoes` registra cada chamada, inclusive as que não geram upload (arquivo idêntico
 * ao anterior), para a tela saber quando a coleta parou.
 */
export const ingestTokens = pgTable("ingest_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  label: text("label").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export type ColetorResultado = "sucesso" | "sem_mudanca" | "erro" | "simulacao";

export const coletorExecucoes = pgTable(
  "coletor_execucoes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    tokenId: uuid("token_id").references(() => ingestTokens.id, { onDelete: "set null" }),
    iniciadoEm: timestamp("iniciado_em", { withTimezone: true }).notNull().defaultNow(),
    concluidoEm: timestamp("concluido_em", { withTimezone: true }),
    janelaInicio: date("janela_inicio"),
    janelaFim: date("janela_fim"),
    resultado: text("resultado").$type<ColetorResultado>().notNull(),
    uploadId: uuid("upload_id").references(() => uploads.id, { onDelete: "set null" }),
    linhas: integer("linhas"),
    mensagem: text("mensagem"),
    detalhe: jsonb("detalhe"),
  },
  (table) => [index("idx_coletor_execucoes_tenant_inicio").on(table.tenantId, table.iniciadoEm)],
);

export type IngestToken = typeof ingestTokens.$inferSelect;
export type ColetorExecucao = typeof coletorExecucoes.$inferSelect;
