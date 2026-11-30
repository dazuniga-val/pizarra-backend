-- Módulo Clases (Uriel): modo de acceso y código de acceso de la clase.
ALTER TABLE `clases`
  ADD COLUMN `modo_acceso` ENUM('grupo', 'codigo') NOT NULL DEFAULT 'grupo',
  ADD COLUMN `codigo_acceso` VARCHAR(12) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `clases_codigo_acceso_key` ON `clases`(`codigo_acceso`);
