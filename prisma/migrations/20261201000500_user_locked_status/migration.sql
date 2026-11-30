-- Módulo Usuarios: nuevo estado 'bloqueado'.
ALTER TABLE `usuarios` MODIFY `estado` ENUM('activo', 'inactivo', 'pendiente', 'bloqueado') NOT NULL DEFAULT 'activo';
