from fastapi import APIRouter

from app.database import Db
from app.schemas import TimerStateIn, TimerStateOut
from app.services import timer_state_service

router = APIRouter(prefix="/api", tags=["timer"])


@router.get("/timer-state", response_model=TimerStateOut)
def get_timer_state(db: Db, user_id: int):
    """The live timer shared by all of `user_id`'s browsers (version 0 = none yet)."""
    return timer_state_service.get_timer_state(db, user_id)


@router.put("/timer-state/{user_id}", response_model=TimerStateOut)
def put_timer_state(user_id: int, payload: TimerStateIn, db: Db):
    """Replace the shared timer if `base_version` is still current, else 409."""
    return timer_state_service.put_timer_state(db, user_id, payload.base_version, payload.state)
