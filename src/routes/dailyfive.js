'use strict';
// Daily Five (see src/dailyfive.js)
//  GET  /api/daily5        today's five tasks, what is done, and the quiz question
//  POST /api/daily5/quiz   { choice }  one try a day
const { HttpError } = require('../util');
const D5 = require('../dailyfive');

module.exports = ({ route }) => {
  route('GET', '/api/daily5', (ctx) => D5.view(ctx.user), { auth: true });
  route('POST', '/api/daily5/quiz', (ctx) => {
    const r = D5.answerQuiz(ctx.user, ctx.body.choice);
    if (r.error) throw new HttpError(400, r.error);
    return { ...r.view, dailyFive: r.done, coinsNow: ctx.user.coins };
  }, { auth: true });
};
