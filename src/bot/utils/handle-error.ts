export function handleError(error: any, context?: string) {
  console.error(
    `Error${context ? ` [${context}]` : ""}: ${JSON.stringify(
      describeError(error)
    )}`,
    error?.stack ?? ""
  );
}

// Plain object that is safe to log and to store in the db
export function describeError(error: any) {
  return {
    name: error?.name,
    message: error?.message ?? String(error),
    status: error?.status,
    code: error?.code,
    type: error?.type,
  };
}
