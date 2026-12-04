import { test, expect } from '../../fixtures/auth.fixture';
import { APP_ENDPOINTS, API_BASE } from '../../helpers/constants';
import { expectSuccessData } from '../../helpers/response';

/**
 * M25 — Distribución del cliente MCP.
 *
 * El servidor MCP corre en la máquina de cada persona; estas rutas son para que lo consiga
 * alguien que no tiene el repositorio. Lo que importa verificar es el CORTE: el instalador
 * tiene que ser público (quien lo corre todavía no tiene token) y el paquete NO, porque el
 * catálogo describe en detalle cómo opera la empresa.
 */
test.describe('M25: Distribución del cliente MCP', () => {
  test('M25.1 - el instalador es PÚBLICO y trae la URL de la API ya puesta', async ({ unauthApi }) => {
    const res = await unauthApi.get(`${APP_ENDPOINTS.mcp}/instalar.sh`);
    expect(res.status()).toBe(200);
    const script = await res.text();
    expect(script.startsWith('#!/usr/bin/env bash')).toBeTruthy();
    // El marcador se reemplaza al servir: si quedara sin resolver, el instalador apuntaría
    // a la nada y el error recién aparecería en la máquina del que lo corre.
    expect(script).not.toContain('{{API_URL}}');
    expect(script).toContain('/auth/signin');
  });

  test('M25.2 - la versión es pública y anuncia el sha256 del paquete', async ({ unauthApi }) => {
    const data = await expectSuccessData(await unauthApi.get(`${APP_ENDPOINTS.mcp}/version`), 200);
    expect(data.version).toBeTruthy();
    expect(data.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(data.tamano).toBeGreaterThan(1000);
  });

  test('M25.3 - el PAQUETE exige sesión: sin token da 401', async ({ unauthApi }) => {
    const res = await unauthApi.get(`${APP_ENDPOINTS.mcp}/paquete.tgz`);
    expect(res.status()).toBe(401);
  });

  test('M25.4 - con sesión se descarga, y lo que llega coincide con el hash anunciado', async ({ authedApi, unauthApi }) => {
    // Alcanza con estar logueado: no pide capability. El fixture tiene un rol acotado
    // (areas + usuarios:read) justamente para probar que NO hace falta ninguna.
    const res = await authedApi.get(`${APP_ENDPOINTS.mcp}/paquete.tgz`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('gzip');

    const cuerpo = await res.body();
    const { createHash } = await import('crypto');
    const hash = createHash('sha256').update(cuerpo).digest('hex');
    expect(hash).toBe(res.headers()['x-paquete-sha256']);

    const anunciado = await expectSuccessData(await unauthApi.get(`${APP_ENDPOINTS.mcp}/version`), 200);
    expect(hash).toBe(anunciado.sha256);
    expect(cuerpo.length).toBe(anunciado.tamano);
  });

  test('M25.5 - el paquete trae el prefijo `package/` y NO lleva secretos', async ({ authedApi }) => {
    const res = await authedApi.get(`${APP_ENDPOINTS.mcp}/paquete.tgz`);
    const { execFileSync } = await import('child_process');
    const { writeFileSync, mkdtempSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');

    const dir = mkdtempSync(join(tmpdir(), 'm25-'));
    const tgz = join(dir, 'p.tgz');
    writeFileSync(tgz, await res.body());
    const entradas = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n').filter(Boolean);

    // Sin el prefijo, el instalador (que extrae con --strip-components=1, la convención de
    // npm) se come el package.json y deja una instalación que no arranca.
    expect(entradas).toContain('package/package.json');
    expect(entradas.some(e => e.startsWith('package/src/'))).toBeTruthy();
    expect(entradas.every(e => e.startsWith('package/'))).toBeTruthy();

    // Lo que NUNCA puede viajar: la configuración de alguien ni su sesión.
    expect(entradas.some(e => e === 'package/.env')).toBeFalsy();
    expect(entradas.some(e => e.includes('credenciales.json'))).toBeFalsy();
    expect(entradas.some(e => e.includes('node_modules'))).toBeFalsy();
    // El ejemplo SÍ va: es la documentación de qué se puede configurar.
    expect(entradas).toContain('package/.env.example');
  });
});
