-- Renombra tablas, columnas, índices, llaves foráneas y valores de enums al español.
-- Escrita a mano para CONSERVAR LOS DATOS (Prisma por sí solo generaría DROP + CREATE).
-- Pasos: 1) quitar llaves foráneas · 2) renombrar tablas · 3) renombrar columnas e índices
--        4) traducir valores de enums · 5) recrear llaves foráneas con sus nuevos nombres.

-- ── 1. Quitar llaves foráneas y sus índices implícitos ───────────────────────
ALTER TABLE `study_groups` DROP FOREIGN KEY `study_groups_category_id_fkey`;
ALTER TABLE `study_groups` DROP FOREIGN KEY `study_groups_teacher_id_fkey`;
ALTER TABLE `group_members` DROP FOREIGN KEY `group_members_group_id_fkey`;
ALTER TABLE `group_members` DROP FOREIGN KEY `group_members_user_id_fkey`;
ALTER TABLE `classrooms` DROP FOREIGN KEY `classrooms_group_id_fkey`;
ALTER TABLE `classes` DROP FOREIGN KEY `classes_group_id_fkey`;
ALTER TABLE `classes` DROP FOREIGN KEY `classes_classroom_id_fkey`;
ALTER TABLE `classes` DROP FOREIGN KEY `classes_created_by_fkey`;
ALTER TABLE `class_sessions` DROP FOREIGN KEY `class_sessions_class_id_fkey`;
ALTER TABLE `class_sessions` DROP FOREIGN KEY `class_sessions_classroom_id_fkey`;
ALTER TABLE `class_sessions` DROP FOREIGN KEY `class_sessions_started_by_fkey`;
ALTER TABLE `session_participants` DROP FOREIGN KEY `session_participants_session_id_fkey`;
ALTER TABLE `session_participants` DROP FOREIGN KEY `session_participants_user_id_fkey`;
ALTER TABLE `session_events` DROP FOREIGN KEY `session_events_session_id_fkey`;
ALTER TABLE `session_events` DROP FOREIGN KEY `session_events_actor_id_fkey`;
ALTER TABLE `session_events` DROP FOREIGN KEY `session_events_target_user_id_fkey`;
ALTER TABLE `saved_boards` DROP FOREIGN KEY `saved_boards_class_id_fkey`;
ALTER TABLE `saved_boards` DROP FOREIGN KEY `saved_boards_session_id_fkey`;
ALTER TABLE `saved_boards` DROP FOREIGN KEY `saved_boards_created_by_fkey`;

-- MySQL creó estos índices al agregar las llaves (no había otro índice usable); se recrean en el paso 5.
DROP INDEX `classes_classroom_id_fkey` ON `classes`;
DROP INDEX `classes_created_by_fkey` ON `classes`;
DROP INDEX `class_sessions_classroom_id_fkey` ON `class_sessions`;
DROP INDEX `class_sessions_started_by_fkey` ON `class_sessions`;
DROP INDEX `session_events_actor_id_fkey` ON `session_events`;
DROP INDEX `session_events_target_user_id_fkey` ON `session_events`;
DROP INDEX `saved_boards_session_id_fkey` ON `saved_boards`;
DROP INDEX `saved_boards_created_by_fkey` ON `saved_boards`;

-- ── 2. Renombrar tablas ──────────────────────────────────────────────────────
RENAME TABLE
  `users` TO `usuarios`,
  `group_categories` TO `categorias_grupo`,
  `study_groups` TO `grupos`,
  `group_members` TO `miembros_grupo`,
  `classrooms` TO `aulas`,
  `classes` TO `clases`,
  `class_sessions` TO `sesiones_clase`,
  `session_participants` TO `participantes_sesion`,
  `session_events` TO `eventos_sesion`,
  `saved_boards` TO `tableros_guardados`,
  `service_health_checks` TO `verificaciones_salud`;

-- ── 3. Renombrar columnas e índices ──────────────────────────────────────────
ALTER TABLE `usuarios`
  RENAME COLUMN `name` TO `nombre`,
  RENAME COLUMN `username` TO `usuario`,
  RENAME COLUMN `email` TO `correo`,
  RENAME COLUMN `password_hash` TO `contrasena_hash`,
  RENAME COLUMN `role` TO `rol`,
  RENAME COLUMN `status` TO `estado`,
  RENAME COLUMN `created_at` TO `creado_en`,
  RENAME COLUMN `updated_at` TO `actualizado_en`,
  RENAME INDEX `users_username_key` TO `usuarios_usuario_key`,
  RENAME INDEX `users_email_key` TO `usuarios_correo_key`,
  RENAME INDEX `users_role_idx` TO `usuarios_rol_idx`,
  RENAME INDEX `users_created_at_idx` TO `usuarios_creado_en_idx`;

ALTER TABLE `categorias_grupo`
  RENAME COLUMN `name` TO `nombre`,
  RENAME INDEX `group_categories_name_key` TO `categorias_grupo_nombre_key`;

ALTER TABLE `grupos`
  RENAME COLUMN `name` TO `nombre`,
  RENAME COLUMN `code` TO `codigo`,
  RENAME COLUMN `category_id` TO `categoria_id`,
  RENAME COLUMN `teacher_id` TO `profesor_id`,
  RENAME COLUMN `status` TO `estado`,
  RENAME COLUMN `created_at` TO `creado_en`,
  RENAME COLUMN `updated_at` TO `actualizado_en`,
  RENAME INDEX `study_groups_code_key` TO `grupos_codigo_key`,
  RENAME INDEX `study_groups_teacher_id_status_idx` TO `grupos_profesor_id_estado_idx`,
  RENAME INDEX `study_groups_category_id_idx` TO `grupos_categoria_id_idx`;

ALTER TABLE `miembros_grupo`
  RENAME COLUMN `group_id` TO `grupo_id`,
  RENAME COLUMN `user_id` TO `usuario_id`,
  RENAME COLUMN `joined_at` TO `unido_en`,
  RENAME INDEX `group_members_user_id_idx` TO `miembros_grupo_usuario_id_idx`;

ALTER TABLE `aulas`
  RENAME COLUMN `name` TO `nombre`,
  RENAME COLUMN `capacity` TO `capacidad`,
  RENAME COLUMN `group_id` TO `grupo_id`,
  RENAME COLUMN `created_at` TO `creado_en`,
  RENAME INDEX `classrooms_group_id_idx` TO `aulas_grupo_id_idx`;

ALTER TABLE `clases`
  RENAME COLUMN `group_id` TO `grupo_id`,
  RENAME COLUMN `classroom_id` TO `aula_id`,
  RENAME COLUMN `title` TO `titulo`,
  RENAME COLUMN `scheduled_start` TO `inicio_programado`,
  RENAME COLUMN `scheduled_end` TO `fin_programado`,
  RENAME COLUMN `status` TO `estado`,
  RENAME COLUMN `created_by` TO `creado_por`,
  RENAME COLUMN `created_at` TO `creado_en`,
  RENAME COLUMN `updated_at` TO `actualizado_en`,
  RENAME INDEX `classes_group_id_scheduled_start_idx` TO `clases_grupo_id_inicio_programado_idx`,
  RENAME INDEX `classes_status_scheduled_start_idx` TO `clases_estado_inicio_programado_idx`;

ALTER TABLE `sesiones_clase`
  RENAME COLUMN `class_id` TO `clase_id`,
  RENAME COLUMN `classroom_id` TO `aula_id`,
  RENAME COLUMN `started_by` TO `iniciada_por`,
  RENAME COLUMN `started_at` TO `iniciada_en`,
  RENAME COLUMN `ended_at` TO `finalizada_en`,
  RENAME INDEX `class_sessions_started_at_idx` TO `sesiones_clase_iniciada_en_idx`,
  RENAME INDEX `class_sessions_ended_at_idx` TO `sesiones_clase_finalizada_en_idx`,
  RENAME INDEX `class_sessions_class_id_idx` TO `sesiones_clase_clase_id_idx`;

ALTER TABLE `participantes_sesion`
  RENAME COLUMN `session_id` TO `sesion_id`,
  RENAME COLUMN `user_id` TO `usuario_id`,
  RENAME COLUMN `joined_at` TO `entrada_en`,
  RENAME COLUMN `left_at` TO `salida_en`,
  RENAME COLUMN `reconnections` TO `reconexiones`,
  RENAME INDEX `session_participants_user_id_idx` TO `participantes_sesion_usuario_id_idx`,
  RENAME INDEX `session_participants_session_id_user_id_key` TO `participantes_sesion_sesion_id_usuario_id_key`;

ALTER TABLE `eventos_sesion`
  RENAME COLUMN `session_id` TO `sesion_id`,
  RENAME COLUMN `type` TO `tipo`,
  RENAME COLUMN `target_user_id` TO `usuario_destino_id`,
  RENAME COLUMN `occurred_at` TO `ocurrido_en`,
  RENAME COLUMN `payload` TO `datos`,
  RENAME INDEX `session_events_session_id_type_idx` TO `eventos_sesion_sesion_id_tipo_idx`,
  RENAME INDEX `session_events_occurred_at_idx` TO `eventos_sesion_ocurrido_en_idx`;

ALTER TABLE `tableros_guardados`
  RENAME COLUMN `class_id` TO `clase_id`,
  RENAME COLUMN `session_id` TO `sesion_id`,
  RENAME COLUMN `title` TO `titulo`,
  RENAME COLUMN `storage_key` TO `clave_almacenamiento`,
  RENAME COLUMN `created_by` TO `creado_por`,
  RENAME COLUMN `created_at` TO `creado_en`,
  RENAME INDEX `saved_boards_class_id_idx` TO `tableros_guardados_clase_id_idx`;

ALTER TABLE `verificaciones_salud`
  RENAME COLUMN `service` TO `servicio`,
  RENAME COLUMN `ok` TO `correcto`,
  RENAME COLUMN `latency_ms` TO `latencia_ms`,
  RENAME COLUMN `checked_at` TO `verificado_en`,
  RENAME INDEX `service_health_checks_checked_at_idx` TO `verificaciones_salud_verificado_en_idx`;

-- ── 4. Traducir valores de enums (ampliar → actualizar → reducir, sin perder filas) ──
ALTER TABLE `usuarios` MODIFY `estado` ENUM('active', 'inactive', 'pending', 'activo', 'inactivo', 'pendiente') NOT NULL DEFAULT 'active';
UPDATE `usuarios` SET `estado` = CASE `estado` WHEN 'active' THEN 'activo' WHEN 'inactive' THEN 'inactivo' WHEN 'pending' THEN 'pendiente' ELSE `estado` END;
ALTER TABLE `usuarios` MODIFY `estado` ENUM('activo', 'inactivo', 'pendiente') NOT NULL DEFAULT 'activo';

ALTER TABLE `grupos` MODIFY `estado` ENUM('active', 'archived', 'activo', 'archivado') NOT NULL DEFAULT 'active';
UPDATE `grupos` SET `estado` = CASE `estado` WHEN 'active' THEN 'activo' WHEN 'archived' THEN 'archivado' ELSE `estado` END;
ALTER TABLE `grupos` MODIFY `estado` ENUM('activo', 'archivado') NOT NULL DEFAULT 'activo';

ALTER TABLE `clases` MODIFY `estado` ENUM('scheduled', 'open', 'closed', 'cancelled', 'programada', 'abierta', 'cerrada', 'cancelada') NOT NULL DEFAULT 'scheduled';
UPDATE `clases` SET `estado` = CASE `estado`
  WHEN 'scheduled' THEN 'programada' WHEN 'open' THEN 'abierta' WHEN 'closed' THEN 'cerrada' WHEN 'cancelled' THEN 'cancelada'
  ELSE `estado` END;
ALTER TABLE `clases` MODIFY `estado` ENUM('programada', 'abierta', 'cerrada', 'cancelada') NOT NULL DEFAULT 'programada';

ALTER TABLE `eventos_sesion` MODIFY `tipo` ENUM(
  'whiteboard_opened', 'whiteboard_closed', 'screen_share_started', 'screen_share_stopped',
  'pencil_granted', 'pencil_released', 'camera_on', 'camera_off',
  'pizarron_abierto', 'pizarron_cerrado', 'pantalla_compartida_iniciada', 'pantalla_compartida_detenida',
  'lapiz_asignado', 'lapiz_liberado', 'camara_encendida', 'camara_apagada') NOT NULL;
UPDATE `eventos_sesion` SET `tipo` = CASE `tipo`
  WHEN 'whiteboard_opened' THEN 'pizarron_abierto'
  WHEN 'whiteboard_closed' THEN 'pizarron_cerrado'
  WHEN 'screen_share_started' THEN 'pantalla_compartida_iniciada'
  WHEN 'screen_share_stopped' THEN 'pantalla_compartida_detenida'
  WHEN 'pencil_granted' THEN 'lapiz_asignado'
  WHEN 'pencil_released' THEN 'lapiz_liberado'
  WHEN 'camera_on' THEN 'camara_encendida'
  WHEN 'camera_off' THEN 'camara_apagada'
  ELSE `tipo` END;
ALTER TABLE `eventos_sesion` MODIFY `tipo` ENUM(
  'pizarron_abierto', 'pizarron_cerrado', 'pantalla_compartida_iniciada', 'pantalla_compartida_detenida',
  'lapiz_asignado', 'lapiz_liberado', 'camara_encendida', 'camara_apagada') NOT NULL;

-- ── 5. Recrear llaves foráneas con sus nombres nuevos ────────────────────────
ALTER TABLE `grupos` ADD CONSTRAINT `grupos_categoria_id_fkey` FOREIGN KEY (`categoria_id`) REFERENCES `categorias_grupo`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `grupos` ADD CONSTRAINT `grupos_profesor_id_fkey` FOREIGN KEY (`profesor_id`) REFERENCES `usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `miembros_grupo` ADD CONSTRAINT `miembros_grupo_grupo_id_fkey` FOREIGN KEY (`grupo_id`) REFERENCES `grupos`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `miembros_grupo` ADD CONSTRAINT `miembros_grupo_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuarios`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `aulas` ADD CONSTRAINT `aulas_grupo_id_fkey` FOREIGN KEY (`grupo_id`) REFERENCES `grupos`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `clases` ADD CONSTRAINT `clases_grupo_id_fkey` FOREIGN KEY (`grupo_id`) REFERENCES `grupos`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `clases` ADD CONSTRAINT `clases_aula_id_fkey` FOREIGN KEY (`aula_id`) REFERENCES `aulas`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `clases` ADD CONSTRAINT `clases_creado_por_fkey` FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `sesiones_clase` ADD CONSTRAINT `sesiones_clase_clase_id_fkey` FOREIGN KEY (`clase_id`) REFERENCES `clases`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `sesiones_clase` ADD CONSTRAINT `sesiones_clase_aula_id_fkey` FOREIGN KEY (`aula_id`) REFERENCES `aulas`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `sesiones_clase` ADD CONSTRAINT `sesiones_clase_iniciada_por_fkey` FOREIGN KEY (`iniciada_por`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `participantes_sesion` ADD CONSTRAINT `participantes_sesion_sesion_id_fkey` FOREIGN KEY (`sesion_id`) REFERENCES `sesiones_clase`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `participantes_sesion` ADD CONSTRAINT `participantes_sesion_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuarios`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `eventos_sesion` ADD CONSTRAINT `eventos_sesion_sesion_id_fkey` FOREIGN KEY (`sesion_id`) REFERENCES `sesiones_clase`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `eventos_sesion` ADD CONSTRAINT `eventos_sesion_actor_id_fkey` FOREIGN KEY (`actor_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `eventos_sesion` ADD CONSTRAINT `eventos_sesion_usuario_destino_id_fkey` FOREIGN KEY (`usuario_destino_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `tableros_guardados` ADD CONSTRAINT `tableros_guardados_clase_id_fkey` FOREIGN KEY (`clase_id`) REFERENCES `clases`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `tableros_guardados` ADD CONSTRAINT `tableros_guardados_sesion_id_fkey` FOREIGN KEY (`sesion_id`) REFERENCES `sesiones_clase`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `tableros_guardados` ADD CONSTRAINT `tableros_guardados_creado_por_fkey` FOREIGN KEY (`creado_por`) REFERENCES `usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
