export const santaReleased = process.env.NEXT_PUBLIC_SECRET_SANTA_ENABLED === "true"
  || (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_LOCAL_WORKSPACE === "true");
