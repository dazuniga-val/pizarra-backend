-- Perfil (responsable: David): avatar del usuario y preferencias personales.

-- Ruta relativa del avatar dentro de UPLOADS_DIR (NULL = sin avatar).
ALTER TABLE `usuarios` ADD COLUMN `avatar_ruta` VARCHAR(255) NULL;

-- Preferencias 1:1 con el usuario. Se crean bajo demanda (upsert) al guardar el perfil.
CREATE TABLE `preferencias_usuario` (
    `usuario_id` CHAR(36) NOT NULL,
    `tema` VARCHAR(10) NOT NULL DEFAULT 'system',
    `idioma` VARCHAR(5) NOT NULL DEFAULT 'es',
    `notificaciones` BOOLEAN NOT NULL DEFAULT true,
    `camara_dispositivo_id` VARCHAR(255) NULL,
    `microfono_dispositivo_id` VARCHAR(255) NULL,
    `actualizado_en` DATETIME(3) NOT NULL,

    PRIMARY KEY (`usuario_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `preferencias_usuario` ADD CONSTRAINT `preferencias_usuario_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuarios`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
