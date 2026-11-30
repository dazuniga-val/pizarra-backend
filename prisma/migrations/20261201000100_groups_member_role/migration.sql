-- Grupos: rol del miembro dentro del grupo ('alumno' por defecto, 'ayudante' asiste al profesor).
ALTER TABLE `miembros_grupo`
  ADD COLUMN `rol` ENUM('alumno', 'ayudante') NOT NULL DEFAULT 'alumno';
