-- Solo desarrollo: `prisma migrate dev` crea una base de datos temporal (shadow database)
-- para comparar migraciones, por lo que el usuario de la aplicación necesita poder crearla.
GRANT ALL PRIVILEGES ON *.* TO 'aula'@'%';
FLUSH PRIVILEGES;
