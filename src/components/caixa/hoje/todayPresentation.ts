const wholeMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
const centsMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
export const todayMoney = (value: number) => (Number.isInteger(value)?wholeMoney:centsMoney).format(value);

