import type { NestExpressApplication } from '@nestjs/platform-express';

function isLocalViteOrigin(origin: string) {
  if (process.env.NODE_ENV !== 'development') return false;

  try {
    const url = new URL(origin);
    const port = Number(url.port);
    return (
      url.origin === origin &&
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname) &&
      port >= 5173 &&
      port <= 5199
    );
  } catch {
    return false;
  }
}

export function configureHttp(app: NestExpressApplication) {
  app.enableCors({
    origin: (origin, callback) => {
      const allowedOrigins = [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'https://whazzonline.com',
        'https://www.whazzonline.com',
      ];
      callback(
        null,
        !origin || allowedOrigins.includes(origin) || isLocalViteOrigin(origin),
      );
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    maxAge: 600,
  });
}
