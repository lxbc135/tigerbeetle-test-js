import {
  createClient,
  id,
  AccountFlags,
  TransferFlags,
  CreateAccountError,
  CreateTransferError,
  type Client,
  type Account,
} from "tigerbeetle-node";

export interface CreateAccountOptions {
  /** Explicit account ID. Defaults to an auto-generated ID via `id()`. */
  id?: bigint;
  /** Ledger identifier (e.g. currency / asset type). */
  ledger: number;
  /** Account code for categorisation. */
  code: number;
  flags?: AccountFlags;
  user_data_128?: bigint;
  user_data_64?: bigint;
  user_data_32?: number;
}

export class RateLimitingError extends Error {}

const LEDGER_ID = 1;
const ACCOUNT_CODE = 1;
const OPERATOR_ACCOUNT_ID = 9_001_000_000_000_000_001n;
const nRequestsPerMinute = 10n;

export class RateLimiting {
  private readonly client: Client;

  public static async createRateLimiting(address = "127.0.0.1:3000", clusterId = 0n) {
    const replicaAddress = normalizeReplicaAddress(address);
    const client = createClient({
      cluster_id: clusterId,
      replica_addresses: [replicaAddress],
    });

    console.log("Connected to TigerBeetle at 127.0.0.1:3000");

    // Create "operator" account
    const errors = await client.createAccounts([{
      id: OPERATOR_ACCOUNT_ID,
      ledger: LEDGER_ID,
      code: ACCOUNT_CODE,
      debits_pending: 0n,
      debits_posted: 0n,
      credits_pending: 0n,
      credits_posted: 0n,
      reserved: 0,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      flags: AccountFlags.none,
      timestamp: 0n,
    }]);

    // If the operator account already exists, that's fine - it means another instance of this service is running.
    if (errors.length > 0 && errors[0].result !== CreateAccountError.exists) {
      const { result } = errors[0];
      throw new RateLimitingError(
        `Failed to create operator account: ${CreateAccountError[result]}`
      );
    }

    return new RateLimiting(client);
  }

  private constructor(client: Client) {
    this.client = client;
  }

  async createUserAccount(userAccountId: bigint): Promise<UserAccount> {
    const accountId = userAccountId ?? id();

    const account: Account = {
      id: accountId,
      ledger: LEDGER_ID,
      code: ACCOUNT_CODE,
      debits_pending: 0n,
      debits_posted: 0n,
      credits_pending: 0n,
      credits_posted: 0n,
      reserved: 0,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      flags: AccountFlags.debits_must_not_exceed_credits,
      timestamp: 0n,
    };

    const errors = await this.client.createAccounts([account]);

    // If the operator account already exists, that's fine - it means we've already created it in a previous run.
    if (errors.length > 0 && errors[0].result !== CreateAccountError.exists) {
      const { result } = errors[0];
      throw new RateLimitingError(
        `Failed to create user account ${accountId}: ${CreateAccountError[result]}`
      );
    }

    const userAccount = new UserAccount(accountId, this.client);
    await userAccount.resetLimit();
    return userAccount;
  }

  close(): void {
    this.client.destroy();
  }
}

export class UserAccount {
  constructor(public readonly accountId: bigint, private readonly client: Client) {}

  async resetLimit() {
    // TODO: handle partially spent limits
    const transfer = {
      id: id(),
      pending_id: 0n,
      debit_account_id: OPERATOR_ACCOUNT_ID,
      credit_account_id: this.accountId,
      amount: nRequestsPerMinute,
      ledger: LEDGER_ID,
      code: ACCOUNT_CODE,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      timeout: 0,
      flags: TransferFlags.none,
      timestamp: 0n,
    };

    const errors = await this.client.createTransfers([transfer]);

    if (errors.length > 0) {
      const { result } = errors[0];
      throw new RateLimitingError(
        `Failed to reset limit for user ${this.accountId}: ${CreateTransferError[result]}`
      );
    }
  }

  /**
   * It's okay if this pending transfer is not posted within the timeout window,
   * as it will simply expire and not affect the user's balance.
   * This allows for some flexibility in processing requests without risking
   *  permanent denial of service due to timing issues.
   *
   * @returns pending transfer ID
   */
  public async pending(): Promise<bigint> {
    const transfer = {
      id: id(),
      pending_id: 0n,
      debit_account_id: this.accountId,
      credit_account_id: OPERATOR_ACCOUNT_ID,
      amount: 1n, // Each request costs 1 unit
      ledger: LEDGER_ID,
      code: ACCOUNT_CODE,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      timeout: 60, // Request expires after 60 seconds
      flags: TransferFlags.pending,
      timestamp: 0n,
    };
    const errors = await this.client.createTransfers([transfer]);
    if (errors.length > 0) {
      const { result } = errors[0];
      throw new RateLimitingError(
        `Failed to create pending request for user ${this.accountId}: ${CreateTransferError[result]}`
      );
    }
    return transfer.id;
  }

  public async post(pendingId: bigint): Promise<void> {
    const transfer = {
      id: id(),
      pending_id: pendingId,
      debit_account_id: this.accountId,
      credit_account_id: OPERATOR_ACCOUNT_ID,
      amount: 1n, // Each request costs 1 unit
      ledger: LEDGER_ID,
      code: ACCOUNT_CODE,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      timeout: 0,
      flags: TransferFlags.post_pending_transfer,
      timestamp: 0n,
    };
    const errors = await this.client.createTransfers([transfer]);
    if (errors.length > 0) {
      const { result } = errors[0];
      throw new RateLimitingError(
        `Failed to post pending request for user ${this.accountId}: ${CreateTransferError[result]}`
      );
    }
  }

}
function normalizeReplicaAddress(address: string): string {
  // TigerBeetle expects an IP address; hostnames like "localhost" are rejected.
  return address.replace(/^localhost:/i, "127.0.0.1:");
}
