-- Módulo Pizarra: versiones automáticas del pizarrón (reconstrucción de la sesión).
CREATE TABLE `versiones_tablero` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `sesion_id` CHAR(36) NOT NULL,
    `secuencia` INTEGER NOT NULL,
    `motivo` VARCHAR(20) NOT NULL,
    `paginas` SMALLINT NOT NULL,
    `trazos` INTEGER NOT NULL,
    `contenido` JSON NOT NULL,
    `creado_en` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `versiones_tablero_sesion_id_secuencia_key`(`sesion_id`, `secuencia`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `versiones_tablero` ADD CONSTRAINT `versiones_tablero_sesion_id_fkey` FOREIGN KEY (`sesion_id`) REFERENCES `sesiones_clase`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
