import { commandSpec, disabledHint, invocationPayload } from './commands.js';
import { CliError } from './runtime/output.js';
const base = '/api/v1/assistant';
export function requireEnabled(commandId) {
    const spec = commandSpec(commandId);
    if (spec.availability === 'not_enabled')
        throw new CliError('COMMAND_NOT_ENABLED', 5, disabledHint(spec));
}
export function requireConfirmation(commandId) {
    requireEnabled(commandId);
    if (commandSpec(commandId).confirmation_mode === 'session')
        throw new CliError('CONFIRMATION_REQUIRED', 10, `请先运行 operation plan --command-id ${commandId} --data @payload.json，再 operation get --id UUID，在返回的 confirmation_url 完成 Session 确认，然后 operation execute --id UUID --idempotency-key KEY。Session 确认不证明真人在场。禁止 --yes 跳过。`);
}
function normalizePlanConfirmationUrl(response, origin) {
    if (!origin)
        return response;
    const data = response.data;
    if (!data || typeof data !== 'object' || !('confirmation_url' in data))
        return response;
    const raw = data.confirmation_url;
    if (typeof raw !== 'string' || !raw.trim())
        return response;
    let resolved;
    try {
        resolved = new URL(raw, origin);
    }
    catch {
        throw new CliError('PROTOCOL_MISMATCH', 6);
    }
    const expected = new URL(origin);
    if (expected.protocol === 'https:' && resolved.protocol === 'http:' && resolved.host === expected.host) {
        resolved.protocol = 'https:';
    }
    if (resolved.origin !== expected.origin)
        throw new CliError('ORIGIN_MISMATCH', 6);
    return {
        ...response,
        data: { ...data, confirmation_url: resolved.href },
    };
}
export async function operation(command, session) {
    const action = command.path[1];
    if (action === 'result') {
        if (command.flags['command-id'] === 'file.upload')
            return session.request(`${base}/files/uploads/lookup`, { idempotency_key: command.flags['idempotency-key'] });
        return session.request(`${base}/executions/lookup`, { command_id: command.flags['command-id'], idempotency_key: command.flags['idempotency-key'] });
    }
    if (action === 'plan') {
        const spec = commandSpec(command.id);
        requireEnabled(spec.command_id);
        if (spec.confirmation_mode !== 'session')
            throw new CliError('PLAN_NOT_SUPPORTED');
        const response = await session.request(`${base}/plans`, { command_id: spec.command_id, operation_revision: spec.operation_revision, params: command.params });
        const normalized = normalizePlanConfirmationUrl(response, session.http?.origin);
        process.exitCode = 10;
        return normalized;
    }
    const path = `${base}/plans/${command.flags.id}`;
    if (action === 'get')
        return normalizePlanConfirmationUrl(await session.request(path), session.http?.origin);
    // Reading the plan has no business side effect. A read failure remains a read failure.
    const plan = await session.request(path);
    if (!plan.data || typeof plan.data.command_id !== 'string')
        throw new CliError('PROTOCOL_MISMATCH', 6);
    const spec = commandSpec(plan.data.command_id);
    const commandId = spec.command_id;
    const key = String(command.flags['idempotency-key']);
    invocationPayload({ ...command, id: commandId }, {});
    const response = await session.request(`${path}/execute`, { idempotency_key: key }, { executionContext: { commandId, idempotencyKey: key } });
    if (spec.async_mode === 'job')
        process.exitCode = 11;
    return response;
}
export async function reviewCommand(command, session) {
    const spec = commandSpec('approval.get');
    const response = await session.request(`${base}/commands/approval.get/invoke`, { params: { id: command.params.task_id }, operation_revision: spec.operation_revision });
    const kinds = {
        PROJECT_INITIATION: 'application',
        PROJECT_QUOTATION: 'quotation',
        PROJECT_ACCEPTANCE: 'acceptance',
        PROJECT_OUTPUT_BACKFILL: 'output-backfill',
        PM_MONTH_ATTENDANCE: 'attendance-month',
        PROJECT_QUOTATION_AMENDMENT: 'quotation-amendment',
        HR_CONTRACT_RENEWAL: 'contract-renewal',
        RECRUITMENT_REQUEST: 'recruitment-request',
    };
    const task = response.data;
    let kind = task && kinds[task.type];
    if (task?.type === 'PROJECT_INITIATION' && task.application?.project_type === 'SUBPROJECT') {
        kind = 'subproject';
    }
    if (!kind || task?.id !== command.params.task_id)
        throw new CliError('UNSUPPORTED_APPROVAL_TYPE');
    const id = `approval.${kind}.${command.flags.decision}`;
    return commandSpec(id).command_id;
}
