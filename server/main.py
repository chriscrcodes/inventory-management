import os
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
import itertools
from datetime import date, datetime, timedelta
from typing import List, Literal, Optional
from pydantic import BaseModel, Field, field_validator
from twin.router import router as twin_router
from twin.stream import hub as twin_hub
from mock_data import inventory_items, orders, demand_forecasts, backlog_items, spending_summary, monthly_spending, category_spending, recent_transactions, purchase_orders, submitted_orders, api_tasks

@asynccontextmanager
async def lifespan(app: FastAPI):
    # The Digital Twin simulation ticks only while someone is watching. Tests set
    # TWIN_AUTOSTART=0 so no background task runs and they can drive it by hand.
    if os.getenv("TWIN_AUTOSTART", "1") != "0":
        twin_hub.start()
    yield
    await twin_hub.stop()

app = FastAPI(title="Factory Inventory Management System", lifespan=lifespan)

# Quarter mapping for date filtering
QUARTER_MAP = {
    'Q1-2025': ['2025-01', '2025-02', '2025-03'],
    'Q2-2025': ['2025-04', '2025-05', '2025-06'],
    'Q3-2025': ['2025-07', '2025-08', '2025-09'],
    'Q4-2025': ['2025-10', '2025-11', '2025-12']
}

def filter_by_month(items: list, month: Optional[str]) -> list:
    """Filter items by month/quarter based on order_date field"""
    if not month or month == 'all':
        return items

    if month.startswith('Q'):
        # Handle quarters
        if month in QUARTER_MAP:
            months = QUARTER_MAP[month]
            return [item for item in items if any(m in item.get('order_date', '') for m in months)]
    else:
        # Direct month match
        return [item for item in items if month in item.get('order_date', '')]

    return items

def apply_filters(items: list, warehouse: Optional[str] = None, category: Optional[str] = None,
                 status: Optional[str] = None) -> list:
    """Apply common filters to a list of items"""
    filtered = items

    if warehouse and warehouse != 'all':
        filtered = [item for item in filtered if item.get('warehouse') == warehouse]

    if category and category != 'all':
        filtered = [item for item in filtered if item.get('category', '').lower() == category.lower()]

    if status and status != 'all':
        filtered = [item for item in filtered if item.get('status', '').lower() == status.lower()]

    return filtered

app.include_router(twin_router)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Data models
class InventoryItem(BaseModel):
    id: str
    sku: str
    name: str
    category: str
    warehouse: str
    quantity_on_hand: int
    reorder_point: int
    unit_cost: float
    location: str
    last_updated: str

class Order(BaseModel):
    id: str
    order_number: str
    customer: str
    items: List[dict]
    status: str
    order_date: str
    expected_delivery: str
    total_value: float
    actual_delivery: Optional[str] = None
    warehouse: Optional[str] = None
    category: Optional[str] = None

class DemandForecast(BaseModel):
    id: str
    item_sku: str
    item_name: str
    current_demand: int
    forecasted_demand: int
    trend: str
    period: str
    unit_cost: float
    supplier_name: str
    lead_time_days: int

class RestockingItemRequest(BaseModel):
    sku: str
    quantity: int

class CreateRestockingOrderRequest(BaseModel):
    budget: float
    items: List[RestockingItemRequest]

class RestockingOrderLine(BaseModel):
    sku: str
    name: str
    supplier_name: str
    quantity: int
    unit_cost: float
    line_total: float
    lead_time_days: int

class SubmittedOrder(BaseModel):
    id: str
    submitted_date: str
    budget: float
    total_cost: float
    lines: List[RestockingOrderLine]
    lead_time_days: int
    expected_delivery_date: str
    status: str

# Tasks created through the UI. The client also shows four built-in mock tasks with
# ids 1-4 (see composables/useAuth.js) and tells the two kinds apart by id, so ids
# issued here start well above them.
API_TASK_ID_START = 1000
MAX_API_TASKS = 200
# Monotonic counter: an id is never handed out twice, even after its task is deleted.
# (max(existing ids)+1 would reuse the id of a deleted newest task.)
_task_ids = itertools.count(API_TASK_ID_START)

class Task(BaseModel):
    id: int
    title: str
    priority: Literal["high", "medium", "low"]
    dueDate: str
    status: Literal["pending", "completed"]

class CreateTaskRequest(BaseModel):
    title: str = Field(max_length=200)
    priority: Literal["high", "medium", "low"] = "medium"
    dueDate: str

    @field_validator("title")
    @classmethod
    def title_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("title must not be blank")
        return value

    @field_validator("dueDate")
    @classmethod
    def due_date_is_iso(cls, value: str) -> str:
        # Accept only YYYY-MM-DD; fromisoformat also rejects impossible dates (2025-02-30)
        try:
            date.fromisoformat(value)
        except ValueError:
            raise ValueError("dueDate must be a valid YYYY-MM-DD date")
        return value

class BacklogItem(BaseModel):
    id: str
    order_id: str
    item_sku: str
    item_name: str
    quantity_needed: int
    quantity_available: int
    days_delayed: int
    priority: str
    has_purchase_order: Optional[bool] = False

class PurchaseOrder(BaseModel):
    id: str
    backlog_item_id: str
    supplier_name: str
    quantity: int
    unit_cost: float
    expected_delivery_date: str
    status: str
    created_date: str
    notes: Optional[str] = None

class CreatePurchaseOrderRequest(BaseModel):
    backlog_item_id: str
    supplier_name: str
    quantity: int
    unit_cost: float
    expected_delivery_date: str
    notes: Optional[str] = None

# API endpoints
@app.get("/")
def root():
    return {"message": "Factory Inventory Management System API", "version": "1.0.0"}

@app.get("/api/inventory", response_model=List[InventoryItem])
def get_inventory(
    warehouse: Optional[str] = None,
    category: Optional[str] = None
):
    """Get all inventory items with optional filtering"""
    return apply_filters(inventory_items, warehouse, category)

@app.get("/api/inventory/{item_id}", response_model=InventoryItem)
def get_inventory_item(item_id: str):
    """Get a specific inventory item"""
    item = next((item for item in inventory_items if item["id"] == item_id), None)
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")
    return item

@app.get("/api/orders", response_model=List[Order])
def get_orders(
    warehouse: Optional[str] = None,
    category: Optional[str] = None,
    status: Optional[str] = None,
    month: Optional[str] = None
):
    """Get all orders with optional filtering"""
    filtered_orders = apply_filters(orders, warehouse, category, status)
    filtered_orders = filter_by_month(filtered_orders, month)
    return filtered_orders

@app.get("/api/orders/{order_id}", response_model=Order)
def get_order(order_id: str):
    """Get a specific order"""
    order = next((order for order in orders if order["id"] == order_id), None)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    return order

@app.get("/api/demand", response_model=List[DemandForecast])
def get_demand_forecasts():
    """Get demand forecasts"""
    return demand_forecasts

@app.post("/api/restocking-orders", response_model=SubmittedOrder, status_code=201)
def create_restocking_order(request: CreateRestockingOrderRequest):
    """Submit a restocking order built from demand forecast items"""
    if not request.items:
        raise HTTPException(status_code=400, detail="Order must contain at least one item")

    forecasts_by_sku = {f["item_sku"]: f for f in demand_forecasts}
    lines = []
    for item in request.items:
        forecast = forecasts_by_sku.get(item.sku)
        if forecast is None:
            raise HTTPException(status_code=400, detail=f"Unknown SKU: {item.sku}")
        if item.quantity <= 0:
            raise HTTPException(status_code=400, detail=f"Invalid quantity for {item.sku}")
        # Price and lead time come from server data, never from the client,
        # so a tampered request cannot under-price an order.
        lines.append({
            "sku": item.sku,
            "name": forecast["item_name"],
            "supplier_name": forecast["supplier_name"],
            "quantity": item.quantity,
            "unit_cost": forecast["unit_cost"],
            "line_total": round(item.quantity * forecast["unit_cost"], 2),
            "lead_time_days": forecast["lead_time_days"],
        })

    total_cost = round(sum(line["line_total"] for line in lines), 2)
    if total_cost > request.budget:
        raise HTTPException(status_code=400, detail="Order total exceeds budget")

    # The order is only complete when its slowest line arrives, so the order's
    # lead time is the maximum across lines, not the sum or average.
    lead_time_days = max(line["lead_time_days"] for line in lines)
    now = datetime.now()
    order = {
        "id": f"RST-{len(submitted_orders) + 1:04d}",
        "submitted_date": now.isoformat(timespec="seconds"),
        "budget": request.budget,
        "total_cost": total_cost,
        "lines": lines,
        "lead_time_days": lead_time_days,
        "expected_delivery_date": (now + timedelta(days=lead_time_days)).date().isoformat(),
        "status": "Submitted",
    }
    submitted_orders.append(order)
    return order

@app.get("/api/restocking-orders", response_model=List[SubmittedOrder])
def get_restocking_orders():
    """Get submitted restocking orders, newest first"""
    return list(reversed(submitted_orders))

@app.get("/api/tasks", response_model=List[Task])
def get_tasks():
    """Get tasks created through the UI, newest first"""
    return list(reversed(api_tasks))

@app.post("/api/tasks", response_model=Task, status_code=201)
def create_task(request: CreateTaskRequest):
    """Create a task"""
    if len(api_tasks) >= MAX_API_TASKS:
        raise HTTPException(status_code=400, detail="Task limit reached")
    task = {
        "id": next(_task_ids),
        "title": request.title,
        "priority": request.priority,
        "dueDate": request.dueDate,
        "status": "pending",
    }
    api_tasks.append(task)
    return task

@app.delete("/api/tasks/{task_id}", status_code=204)
def delete_task(task_id: int):
    """Delete a task"""
    task = next((t for t in api_tasks if t["id"] == task_id), None)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    api_tasks.remove(task)
    return Response(status_code=204)

@app.patch("/api/tasks/{task_id}", response_model=Task)
def toggle_task(task_id: int):
    """Toggle a task between pending and completed"""
    task = next((t for t in api_tasks if t["id"] == task_id), None)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    task["status"] = "completed" if task["status"] == "pending" else "pending"
    return task

@app.get("/api/backlog", response_model=List[BacklogItem])
def get_backlog():
    """Get backlog items with purchase order status"""
    # Add has_purchase_order flag to each backlog item
    result = []
    for item in backlog_items:
        item_dict = dict(item)
        # Check if this backlog item has a purchase order
        has_po = any(po["backlog_item_id"] == item["id"] for po in purchase_orders)
        item_dict["has_purchase_order"] = has_po
        result.append(item_dict)
    return result

@app.get("/api/dashboard/summary")
def get_dashboard_summary(
    warehouse: Optional[str] = None,
    category: Optional[str] = None,
    status: Optional[str] = None,
    month: Optional[str] = None
):
    """Get summary statistics for dashboard with optional filtering"""
    # Filter inventory
    filtered_inventory = apply_filters(inventory_items, warehouse, category)

    # Filter orders
    filtered_orders = apply_filters(orders, warehouse, category, status)
    filtered_orders = filter_by_month(filtered_orders, month)

    total_inventory_value = sum(item["quantity_on_hand"] * item["unit_cost"] for item in filtered_inventory)
    low_stock_items = len([item for item in filtered_inventory if item["quantity_on_hand"] <= item["reorder_point"]])
    pending_orders = len([order for order in filtered_orders if order["status"] in ["Processing", "Backordered"]])
    total_backlog_items = len(backlog_items)

    return {
        "total_inventory_value": round(total_inventory_value, 2),
        "low_stock_items": low_stock_items,
        "pending_orders": pending_orders,
        "total_backlog_items": total_backlog_items,
        "total_orders_value": sum(order["total_value"] for order in filtered_orders)
    }

@app.get("/api/spending/summary")
def get_spending_summary():
    """Get spending summary statistics"""
    return spending_summary

@app.get("/api/spending/monthly")
def get_monthly_spending():
    """Get monthly spending breakdown"""
    return monthly_spending

@app.get("/api/spending/categories")
def get_category_spending():
    """Get spending by category"""
    return category_spending

@app.get("/api/spending/transactions")
def get_recent_transactions():
    """Get recent transactions"""
    return recent_transactions

def quarter_label(order_date: str) -> Optional[str]:
    """Map an ISO order date ('YYYY-MM-DD...') to a label like 'Q3-2025'.

    Derived from the parsed year and month rather than matching hard-coded
    '2025-xx' substrings, so orders from other years are grouped correctly
    instead of being silently dropped. Returns None for malformed dates.
    """
    try:
        year = int(order_date[:4])
        month = int(order_date[5:7])
    except ValueError:
        return None
    if not 1 <= month <= 12:
        return None
    return f"Q{(month - 1) // 3 + 1}-{year}"

@app.get("/api/reports/quarterly")
def get_quarterly_reports(
    warehouse: Optional[str] = None,
    category: Optional[str] = None,
    status: Optional[str] = None,
    month: Optional[str] = None
):
    """Get quarterly performance reports, honouring the same filters as /api/orders"""
    # Same filter pipeline as /api/orders so the Reports page respects the global filter bar
    filtered_orders = apply_filters(orders, warehouse, category, status)
    filtered_orders = filter_by_month(filtered_orders, month)

    # Calculate quarterly statistics from orders
    quarters = {}

    for order in filtered_orders:
        order_date = order.get('order_date', '')
        quarter = quarter_label(order_date)
        if quarter is None:
            continue

        if quarter not in quarters:
            quarters[quarter] = {
                'quarter': quarter,
                'total_orders': 0,
                'total_revenue': 0,
                'delivered_orders': 0,
                'avg_order_value': 0
            }

        quarters[quarter]['total_orders'] += 1
        quarters[quarter]['total_revenue'] += order.get('total_value', 0)
        if order.get('status') == 'Delivered':
            quarters[quarter]['delivered_orders'] += 1

    # Calculate averages and fulfillment rate
    result = []
    for q, data in quarters.items():
        if data['total_orders'] > 0:
            data['avg_order_value'] = round(data['total_revenue'] / data['total_orders'], 2)
            data['fulfillment_rate'] = round((data['delivered_orders'] / data['total_orders']) * 100, 1)
        result.append(data)

    # Sort by quarter
    result.sort(key=lambda x: x['quarter'])
    return result

@app.get("/api/reports/monthly-trends")
def get_monthly_trends(
    warehouse: Optional[str] = None,
    category: Optional[str] = None,
    status: Optional[str] = None,
    month: Optional[str] = None
):
    """Get month-over-month trends, honouring the same filters as /api/orders"""
    filtered_orders = apply_filters(orders, warehouse, category, status)
    filtered_orders = filter_by_month(filtered_orders, month)

    months = {}

    for order in filtered_orders:
        order_date = order.get('order_date', '')
        if not order_date:
            continue

        # Extract month (format: YYYY-MM-DD)
        month = order_date[:7]  # Gets YYYY-MM

        if month not in months:
            months[month] = {
                'month': month,
                'order_count': 0,
                'revenue': 0,
                'delivered_count': 0
            }

        months[month]['order_count'] += 1
        months[month]['revenue'] += order.get('total_value', 0)
        if order.get('status') == 'Delivered':
            months[month]['delivered_count'] += 1

    # Convert to list and sort
    result = list(months.values())
    result.sort(key=lambda x: x['month'])
    return result

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8001)
