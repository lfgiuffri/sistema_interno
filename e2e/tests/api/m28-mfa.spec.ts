import { test, expect } from '../../fixtures/auth.fixture';
import { API_BASE, APP_ENDPOINTS, AUTH_ENDPOINTS, makeUser, makeRole } from '../../helpers/constants';
import { expectSuccess, expectSuccessData, expectError, expectAuthResponse } from '../../helpers/response';
import { hardDeleteByPath } from '../../helpers/hardCleanup';
// `otplib` es CommonJS: import NOMBRADO (el default no existe bajo el transform de Playwright).
import { authenticator } from 'otplib';

// Misma ventana que el backend (`kernel/auth/mfa.service.js`): ±1 step de 30 s.
authenticator.options = { window: 1 };

/**
 * M28 — MFA (TOTP + backup codes).
 *
 * El enrolamiento, la activación y el login de dos pasos no tenían NINGUNA cobertura: la
 * única prueba de MFA que existía era `GET /auth/mfa/status` devolviendo false. Eso dejó
 * pasar un bug que en producción dejaba los **backup codes inservibles para entrar**:
 * `users.mfaBackupCodes` es una columna JSON y llega como TEXTO con el conector `mysql`, así
 * que `consumeBackupCode` hacía `.indexOf()` sobre el JSON crudo —que ENCUENTRA el hash,
 * porque es subcadena— y explotaba en el `.filter()` siguiente. Y como `mfaVerifyLogin`
 * atrapa todo y contesta 401 «Token de MFA inválido», el síntoma era un código correcto
 * rechazado, sin un solo error a la vista.
 *
 * ⚠️ Para que estos tests MUERDAN hay que correrlos contra un backend con el conector de
 * producción: `cd backend && DBDRIVER=mysql npm run dev`. Con `mariadb` (el `.env` de
 * desarrollo) el conector parsea solo y pasan igual con el bug puesto.
 */
// Serial: son los pasos de UNA historia (se enrola, se activa, se entra con TOTP, se entra
// con un backup code y se verifica que ese code se quemó).
test.describe.configure({ mode: 'serial' });

test.describe('M28: MFA — TOTP y backup codes', () => {
  const datos = makeUser();
  let userId = 0;
  let roleId = 0;
  let secret = '';
  let backupCodes: string[] = [];

  /** Contexto con la sesión del usuario de prueba (no es ni el admin ni el fixture). */
  const comoElUsuario = async (playwright: typeof import('@playwright/test').test.info extends never ? never : any, accessToken: string) =>
    playwright.request.newContext({ baseURL: `${API_BASE}/`, extraHTTPHeaders: { 'x-access-token': accessToken } });

  /** Login de primer paso: devuelve el `mfaToken` que pide el segundo. */
  const primerPaso = async (anon: { post: Function }) => {
    const res = await anon.post(AUTH_ENDPOINTS.signin, {
      data: { username: datos.username, password: datos.password },
    });
    const data = await expectSuccessData(res, 200);
    expect(data.mfaRequired).toBe(true);
    expect(data.accessToken).toBeUndefined();   // sin el 2º paso no hay sesión
    return data.mfaToken as string;
  };

  test.afterAll(async () => {
    if (userId) await hardDeleteByPath(`users/${userId}`);
    if (roleId) await hardDeleteByPath(`users/roles/${roleId}`);
  });

  test('M28.1 - enrolar devuelve el secreto y los backup codes, pero NO activa MFA', async ({ adminApi, playwright }) => {
    // Rol descartable: el usuario de prueba no puede llevar el de Administrador (comodín `*`
    // y protecciones del último admin), y acá lo que se prueba es el login, no los permisos.
    const rol = await adminApi.post(APP_ENDPOINTS.roles, { data: makeRole() });
    roleId = (await expectSuccessData(rol, 201)).role.id;

    const alta = await adminApi.post(APP_ENDPOINTS.users, { data: { ...datos, roleId } });
    userId = (await expectSuccessData(alta, 201)).id;
    expect(userId).toBeTruthy();

    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });
    const login = await anon.post(AUTH_ENDPOINTS.signin, {
      data: { username: datos.username, password: datos.password },
    });
    const sesion = await expectSuccessData(login, 200);
    expectAuthResponse(sesion);

    const suyo = await comoElUsuario(playwright, sesion.accessToken);
    const enroll = await suyo.post(AUTH_ENDPOINTS.mfaEnroll);
    const data = await expectSuccessData(enroll, 200);

    secret = data.secret;
    backupCodes = data.backupCodes;
    expect(secret).toBeTruthy();
    expect(data.otpauthUrl).toContain('otpauth://');
    expect(Array.isArray(backupCodes)).toBe(true);
    expect(backupCodes.length).toBeGreaterThan(0);

    // Enrolar NO activa: hasta que no se verifica un TOTP, el login sigue siendo de un paso.
    const estado = await suyo.get(AUTH_ENDPOINTS.mfaStatus);
    expect((await expectSuccessData(estado, 200)).mfaEnabled).toBe(false);

    await suyo.dispose();
    await anon.dispose();
  });

  test('M28.2 - activar exige un TOTP válido: uno inventado no alcanza', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });
    const login = await anon.post(AUTH_ENDPOINTS.signin, {
      data: { username: datos.username, password: datos.password },
    });
    const suyo = await comoElUsuario(playwright, (await login.json()).data.accessToken);

    await expectError(await suyo.post(AUTH_ENDPOINTS.mfaActivate, { data: { code: '000000' } }), 400);

    const ok = await suyo.post(AUTH_ENDPOINTS.mfaActivate, { data: { code: authenticator.generate(secret) } });
    await expectSuccess(ok, 200);
    expect((await expectSuccessData(await suyo.get(AUTH_ENDPOINTS.mfaStatus), 200)).mfaEnabled).toBe(true);

    await suyo.dispose();
    await anon.dispose();
  });

  test('M28.3 - con MFA activo el login es de DOS pasos, y el TOTP lo completa', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });
    const mfaToken = await primerPaso(anon);

    const res = await anon.post(AUTH_ENDPOINTS.mfaLogin, {
      data: { mfaToken, code: authenticator.generate(secret) },
    });
    expectAuthResponse(await expectSuccessData(res, 200));
    await anon.dispose();
  });

  test('M28.4 - un BACKUP CODE entra, y es de UN SOLO USO', async ({ playwright }) => {
    // ⚠️ Éste es el test que cubre el bug real. Con `mfaBackupCodes` llegando como texto, un
    // código correcto daba 401 «Token de MFA inválido» —el catch de `mfaVerifyLogin` se come
    // el TypeError— así que no había forma de distinguirlo de un código mal tipeado.
    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });
    const code = backupCodes[0];

    const res = await anon.post(AUTH_ENDPOINTS.mfaLogin, { data: { mfaToken: await primerPaso(anon), code } });
    expectAuthResponse(await expectSuccessData(res, 200));

    // El mismo código no sirve dos veces: el consumo lo saca del set guardado.
    const repetido = await anon.post(AUTH_ENDPOINTS.mfaLogin, { data: { mfaToken: await primerPaso(anon), code } });
    await expectError(repetido, 400);

    // Pero el SIGUIENTE sigue estando: quemar uno no invalida el resto.
    const otro = await anon.post(AUTH_ENDPOINTS.mfaLogin, {
      data: { mfaToken: await primerPaso(anon), code: backupCodes[1] },
    });
    expectAuthResponse(await expectSuccessData(otro, 200));

    await anon.dispose();
  });

  test('M28.5 - un código inventado NO entra, y el mfaToken tampoco se puede inventar', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });

    await expectError(await anon.post(AUTH_ENDPOINTS.mfaLogin, {
      data: { mfaToken: await primerPaso(anon), code: 'NO-EXISTE' },
    }), 400);

    // Un token de MFA falso da 401, no 500: el segundo paso no es un lugar donde adivinar.
    await expectError(await anon.post(AUTH_ENDPOINTS.mfaLogin, {
      data: { mfaToken: 'no.es.un.jwt', code: '123456' },
    }), 401);

    await anon.dispose();
  });

  test('M28.6 - desactivar MFA exige la contraseña actual (step-up)', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: `${API_BASE}/` });
    const login = await anon.post(AUTH_ENDPOINTS.mfaLogin, {
      data: { mfaToken: await primerPaso(anon), code: authenticator.generate(secret) },
    });
    const suyo = await comoElUsuario(playwright, (await login.json()).data.accessToken);

    await expectError(await suyo.post(AUTH_ENDPOINTS.mfaDisable, { data: { password: 'cualquiera' } }), 401);
    await expectSuccess(await suyo.post(AUTH_ENDPOINTS.mfaDisable, { data: { password: datos.password } }), 200);

    // Desactivado, el login vuelve a ser de un paso.
    const directo = await anon.post(AUTH_ENDPOINTS.signin, {
      data: { username: datos.username, password: datos.password },
    });
    expectAuthResponse(await expectSuccessData(directo, 200));

    await suyo.dispose();
    await anon.dispose();
  });
});
